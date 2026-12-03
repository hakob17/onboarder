"""Apollo Federation extractor (schema-first SDL).

Reads a subgraph's `.graphql` / `.graphqls` / `.gql` schema files (and inline
`gql` tagged templates) and turns them into graph nodes:

- root operations (Query / Mutation / Subscription fields) -> `entry_point` nodes,
  so a subgraph's GraphQL API surface shows up like REST endpoints.
- federated object types (`@key`) -> `graphql_entity` nodes, tagged as OWNED by the
  subgraph that declares real fields, or REFERENCED by a subgraph that only extends /
  re-declares it with `@external` fields.

The cross-project linker then wires a reference in one subgraph to the owner in
another (kind `GRAPHQL_ENTITY`) — that edge is the federation topology.
"""
import re

from ..languages import walk_files

SDL_EXTS = {".graphql", ".graphqls", ".gql"}
MAX_SDL_FILES = 400
MAX_SDL_BYTES = 512 * 1024
MAX_JS_BYTES = 512 * 1024      # inline-gql scan: skip bigger (usually generated) JS/TS files
MAX_JS_FILES = 4000            # and bound how many JS/TS files we read at all
_MAX_BRACE_SCAN = 50_000       # safety window for _brace_body (a real type body is tiny)
_ROOT_TYPES = {"Query": "query", "Mutation": "mutation", "Subscription": "subscription"}

# `type X @key(...) {`  /  `extend type X @key(...) {`
_TYPE_RE = re.compile(r'(?:^|\n)\s*(extend\s+)?(?:type|interface)\s+([A-Za-z_]\w*)([^\{]*)\{')
_KEY_RE = re.compile(r'@key\s*\(\s*fields\s*:\s*"([^"]*)"')
# gql`...` / graphql`...` tagged templates in JS/TS
_GQL_TAG_RE = re.compile(r'(?:gql|graphql)\s*`([^`]*)`', re.S)
# a field line inside a type body: name(args?): Type directives?
_FIELD_RE = re.compile(r'^\s*([A-Za-z_]\w*)\s*(?:\([^)]*\))?\s*:\s*([\[\]\w!]+)([^\n]*)$', re.M)


def _brace_body(text: str, brace_idx: int) -> str:
    # Find the matching close brace by jumping brace-to-brace with str.find
    # (C-level) rather than visiting every character in Python. An unbalanced
    # brace — common in a `${...}` interpolation inside a gql template — then
    # costs one failed find per type instead of a full char-by-char scan to
    # EOF, which is what turned a big inline schema into an O(n^2) stall
    # ("stuck on analyzing"). The window is a safety cap; real bodies are tiny.
    end = min(len(text), brace_idx + _MAX_BRACE_SCAN)
    depth = 0
    i = brace_idx
    while i < end:
        nxt_open = text.find("{", i, end)
        nxt_close = text.find("}", i, end)
        if nxt_close == -1:
            break
        if nxt_open != -1 and nxt_open < nxt_close:
            depth += 1
            i = nxt_open + 1
        else:
            depth -= 1
            if depth == 0:
                return text[brace_idx + 1:nxt_close]
            i = nxt_close + 1
    return text[brace_idx + 1:end]


def _scan_sdl(text: str):
    """-> (entities: {name: {owner, ref, key}}, operations: [(optype, field, ret_type)])."""
    entities: dict[str, dict] = {}
    operations: list[tuple[str, str, str]] = []
    for m in _TYPE_RE.finditer(text):
        is_extend = bool(m.group(1))
        name = m.group(2)
        directives = m.group(3) or ""
        body = _brace_body(text, m.end() - 1)
        if name in _ROOT_TYPES:
            optype = _ROOT_TYPES[name]
            for fm in _FIELD_RE.finditer(body):
                ret = fm.group(2).strip("[]!")
                operations.append((optype, fm.group(1), ret))
            continue
        key = _KEY_RE.search(directives)
        if not key and not is_extend:
            continue  # a plain object type, not a federated entity
        fields = list(_FIELD_RE.finditer(body))
        external = sum(1 for fm in fields if "@external" in (fm.group(3) or ""))
        real = sum(1 for fm in fields if "@external" not in (fm.group(3) or ""))
        ent = entities.setdefault(name, {"owner": False, "ref": False,
                                         "key": key.group(1) if key else None})
        # owns it if it contributes real (non-external) fields and isn't a bare extend stub
        if not is_extend and real > 0:
            ent["owner"] = True
        # references it if it only extends / re-declares with @external key fields
        if is_extend or (external > 0 and real == 0):
            ent["ref"] = True
        if key and not ent["key"]:
            ent["key"] = key.group(1)
    return entities, operations


class GraphQLFederationExtractor:
    name = "graphql-federation"

    def extract(self, project_id: str, src_root):
        nodes: dict[str, dict] = {}
        edges: list[dict] = []
        entities: dict[str, dict] = {}   # name -> {owner, ref, key, file, line}
        operations: dict[tuple, dict] = {}
        stats = {"sdl_files": 0, "operations": 0, "owned_entities": 0, "referenced_entities": 0}

        def record(text: str, rel: str):
            ents, ops = _scan_sdl(text)
            for name, info in ents.items():
                e = entities.setdefault(name, {"owner": False, "ref": False,
                                               "key": info["key"], "file": rel})
                e["owner"] = e["owner"] or info["owner"]
                e["ref"] = e["ref"] or info["ref"]
                e["key"] = e["key"] or info["key"]
            for optype, field, ret in ops:
                operations[(optype, field)] = {"ret": ret, "file": rel}

        # Only scan JS/TS for inline `gql` schemas when the project actually uses GraphQL —
        # otherwise reading every source file of a large JS repo is pure waste (and risk).
        scan_js = False
        pkg = src_root / "package.json"
        if pkg.exists():
            try:
                t = pkg.read_text("utf-8", errors="replace")[:100_000]
                scan_js = "graphql" in t or "apollo" in t
            except OSError:
                pass

        sdl_count = 0
        js_count = 0
        for path in walk_files(src_root):
            ext = path.suffix.lower()
            is_sdl = ext in SDL_EXTS
            is_js = scan_js and ext in (".ts", ".tsx", ".js", ".jsx", ".mjs")
            if not is_sdl and not is_js:
                continue
            if is_sdl and sdl_count >= MAX_SDL_FILES:
                continue
            if is_js and js_count >= MAX_JS_FILES:
                continue
            # Check size WITHOUT reading: a generated schema or codegen `graphql.ts`
            # can be many MB, and read_text would pull the whole thing in and (under
            # endpoint AV scanning every read) stall — the "stuck on analyzing" symptom.
            cap = MAX_SDL_BYTES if is_sdl else MAX_JS_BYTES
            try:
                if path.stat().st_size > cap:
                    continue
                text = path.read_text("utf-8", errors="replace")
            except OSError:
                continue
            rel = str(path.relative_to(src_root))
            if is_sdl:
                record(text, rel)
                stats["sdl_files"] += 1
                sdl_count += 1
            else:
                js_count += 1
                if "gql`" not in text and "graphql`" not in text:
                    continue
                for tag in _GQL_TAG_RE.findall(text):
                    if "type " in tag or "extend " in tag:
                        record(tag, rel)

        if not entities and not operations:
            return [], [], {}

        # federated entity nodes (anchors for the cross-subgraph links)
        for name, info in entities.items():
            role = "owner" if info["owner"] and not info["ref"] else (
                "reference" if info["ref"] and not info["owner"] else "shared")
            nid = f"{project_id}:graphql_entity:{name}"
            nodes[nid] = {
                "id": nid, "kind": "graphql_entity", "name": name, "qualified_name": name,
                "file": info["file"], "line_start": 1, "line_end": 1,
                "metadata": {"federation_role": role, "owner": info["owner"],
                             "references": info["ref"], "key": info["key"],
                             "extractor": self.name},
                "confidence": 0.9,
            }
            if info["owner"]:
                stats["owned_entities"] += 1
            if info["ref"] and not info["owner"]:
                stats["referenced_entities"] += 1

        # operation (Query/Mutation/Subscription field) nodes -> entry points
        for (optype, field), info in operations.items():
            op_name = f"{optype} {field}"
            nid = f"{project_id}:entry_point:{op_name}"
            nodes[nid] = {
                "id": nid, "kind": "entry_point", "name": op_name, "qualified_name": op_name,
                "file": info["file"], "line_start": 1, "line_end": 1,
                "metadata": {"http_method": "POST", "path": f"/graphql#{optype}.{field}",
                             "graphql": True, "operation": optype, "returns": info["ret"],
                             "handler": "graphql", "extractor": self.name},
                "confidence": 0.85,
            }
            stats["operations"] += 1
            # if the operation returns a federated entity, wire it to that entity
            ent_id = f"{project_id}:graphql_entity:{info['ret']}"
            if ent_id in nodes:
                edges.append({"src": nid, "dst": ent_id, "kind": "RETURNS", "confidence": 0.7,
                              "evidence": [{"file": info["file"], "line": 1,
                                            "snippet": f"{op_name}: {info['ret']}"}]})

        return list(nodes.values()), edges, stats
