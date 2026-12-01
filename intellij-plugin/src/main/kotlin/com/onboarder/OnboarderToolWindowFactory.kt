package com.onboarder

import com.google.gson.JsonParser
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.components.service
import com.intellij.openapi.diagnostic.thisLogger
import com.intellij.openapi.fileEditor.FileEditorManager
import com.intellij.openapi.fileEditor.OpenFileDescriptor
import com.intellij.openapi.progress.ProgressIndicator
import com.intellij.openapi.progress.ProgressManager
import com.intellij.openapi.progress.Task
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.Messages
import com.intellij.openapi.vfs.LocalFileSystem
import com.intellij.openapi.wm.ToolWindow
import com.intellij.openapi.wm.ToolWindowFactory
import com.intellij.ui.jcef.JBCefApp
import com.intellij.ui.jcef.JBCefBrowser
import com.intellij.ui.jcef.JBCefJSQuery
import org.cef.browser.CefBrowser
import org.cef.browser.CefFrame
import org.cef.handler.CefLoadHandlerAdapter
import java.nio.file.Files
import java.nio.file.Paths
import java.util.Base64
import javax.swing.JLabel
import javax.swing.JPanel
import java.awt.BorderLayout

class OnboarderToolWindowFactory : ToolWindowFactory {
    private val log = thisLogger()

    override fun createToolWindowContent(project: Project, toolWindow: ToolWindow) {
        val contentFactory = com.intellij.ui.content.ContentFactory.getInstance()
        if (!JBCefApp.isSupported()) {
            val panel = JPanel(BorderLayout()).apply {
                add(JLabel("<html>Onboarder needs the embedded browser (JCEF), which isn't available " +
                    "in this IDE. Use the web app instead.</html>"), BorderLayout.CENTER)
            }
            toolWindow.contentManager.addContent(contentFactory.createContent(panel, "", false))
            return
        }

        val browser = JBCefBrowser()
        project.service<OnboarderView>().browser = browser
        com.intellij.openapi.util.Disposer.register(toolWindow.disposable, browser)

        installBridge(project, browser)

        toolWindow.contentManager.addContent(
            contentFactory.createContent(browser.component, "", false),
        )

        // Show something immediately so the panel is never blank while the engine
        // starts (first run extracts + boots the bundled engine — a few seconds).
        browser.loadHTML(statusHtml("Starting Onboarder…",
            "Extracting and starting the local analysis engine, then mapping this project. " +
            "First run can take up to a minute."))

        // Analysis can take a while — do it off the EDT, then load the map.
        ProgressManager.getInstance().run(object : Task.Backgroundable(project, "Onboarder: analyzing project…", true) {
            override fun run(indicator: ProgressIndicator) {
                try {
                    val url = project.service<OnboarderEngine>().mapUrl()
                    ApplicationManager.getApplication().invokeLater { browser.loadURL(url) }
                } catch (e: Exception) {
                    log.warn("Onboarder: failed to start", e)
                    val logHint = "Details in Help → Show Log in Finder (idea.log), lines with \"onboarder\"."
                    ApplicationManager.getApplication().invokeLater {
                        browser.loadHTML(statusHtml("Onboarder couldn't start the local engine",
                            (e.message ?: "unknown error").take(500) + "\n\n" + logHint))
                    }
                }
            }
        })
    }

    private fun statusHtml(title: String, detail: String): String =
        """
        <html><head><meta name="color-scheme" content="light dark"></head>
        <body style="font-family:-apple-system,Segoe UI,sans-serif;margin:0;height:100vh;
          display:flex;align-items:center;justify-content:center;background:#1e1f22;color:#dfe1e5">
          <div style="max-width:460px;padding:28px;text-align:center">
            <div style="font-size:15px;font-weight:600;margin-bottom:10px">${escapeHtml(title)}</div>
            <div style="font-size:12.5px;line-height:1.6;color:#9aa0a6;white-space:pre-wrap">${escapeHtml(detail)}</div>
          </div>
        </body></html>
        """.trimIndent()

    private fun escapeHtml(s: String): String =
        s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")

    /**
     * Make the JCEF frame look like a VS Code webview so the existing SPA bridge works
     * unchanged: define window.acquireVsCodeApi so host.postMessage(...) routes here.
     */
    private fun installBridge(project: Project, browser: JBCefBrowser) {
        val query = JBCefJSQuery.create(browser as com.intellij.ui.jcef.JBCefBrowserBase)
        query.addHandler { raw ->
            handleHostMessage(project, raw)
            null
        }
        val shim = """
            (function(){
              if (window.acquireVsCodeApi) return;
              var post = function(msg){ ${query.inject("JSON.stringify(msg)")} };
              window.acquireVsCodeApi = function(){ return { postMessage: post, getState:function(){}, setState:function(){} }; };
            })();
        """.trimIndent()
        browser.jbCefClient.addLoadHandler(object : CefLoadHandlerAdapter() {
            override fun onLoadStart(b: CefBrowser?, frame: CefFrame?, transitionType: org.cef.network.CefRequest.TransitionType?) {
                b?.executeJavaScript(shim, b.url, 0)
            }
        }, browser.cefBrowser)
    }

    private fun handleHostMessage(project: Project, raw: String) {
        val msg = runCatching { JsonParser.parseString(raw).asJsonObject }.getOrNull() ?: return
        when (msg.get("command")?.asString) {
            "openFile" -> {
                val file = msg.get("file")?.asString ?: return
                val line = msg.get("line")?.asInt ?: 1
                openInEditor(project, file, line)
            }
            "saveFile" -> {
                val name = msg.get("name")?.asString ?: "onboarder-export"
                val data = msg.get("data")?.asString ?: return
                val kind = msg.get("kind")?.asString ?: "text"
                saveArtifact(project, name, data, kind)
            }
            "askIdeAi" -> handOffToIdeAi(project, msg.get("text")?.asString ?: return)
            // select/chat/diff/refresh are host->webview; nothing to do here.
        }
    }

    private val aiToolWindowIds = listOf("AIAssistant", "AI Assistant", "Claude Code", "Copilot Chat", "Junie")

    /** Copy a tool-aware prompt for the user's question and open the IDE's AI chat to paste it. */
    private fun handOffToIdeAi(project: Project, question: String) {
        val prompt = "Use the Onboarder MCP tools (onboarder_overview / onboarder_find_nodes / " +
            "onboarder_trace_flow / onboarder_get_node / onboarder_read_source / onboarder_search_code) " +
            "to answer, grounded in this project's real code and citing file:line.\n\nQuestion: $question"
        com.onboarder.copyToClipboard(prompt)
        ApplicationManager.getApplication().invokeLater {
            val tw = aiToolWindowIds.firstNotNullOfOrNull {
                com.intellij.openapi.wm.ToolWindowManager.getInstance(project).getToolWindow(it)
            }
            tw?.activate(null, true)
            com.onboarder.notify(project,
                if (tw != null) "Question copied — paste it into the AI chat (uses your IDE's AI)."
                else "Question copied. Open your AI assistant's chat and paste it.")
        }
    }

    private fun openInEditor(project: Project, relPath: String, line: Int) {
        val base = project.basePath ?: return
        val abs = Paths.get(base).resolve(relPath).normalize()
        ApplicationManager.getApplication().invokeLater {
            val vf = LocalFileSystem.getInstance().refreshAndFindFileByNioFile(abs) ?: run {
                Messages.showWarningDialog(project, "File not found: $abs", "Onboarder")
                return@invokeLater
            }
            FileEditorManager.getInstance(project)
                .openTextEditor(OpenFileDescriptor(project, vf, (line - 1).coerceAtLeast(0), 0), true)
        }
    }

    private fun saveArtifact(project: Project, name: String, data: String, kind: String) {
        ApplicationManager.getApplication().invokeLater {
            val descriptor = com.intellij.openapi.fileChooser.FileSaverDescriptor("Save Onboarder Export", "")
            val dialog = com.intellij.openapi.fileChooser.FileChooserFactory.getInstance()
                .createSaveFileDialog(descriptor, project)
            val wrapper = dialog.save(null as com.intellij.openapi.vfs.VirtualFile?, name) ?: return@invokeLater
            val bytes = if (kind == "dataurl") {
                // A data: URL is either base64 (e.g. PNG) or percent-encoded text
                // (e.g. SVG from html-to-image: "image/svg+xml;charset=utf-8,%3Csvg…").
                // Decoding the latter as base64 throws "Illegal base64 character".
                val meta = data.substringBefore(",", "")
                val payload = data.substringAfter(",")
                if (meta.contains(";base64")) {
                    Base64.getDecoder().decode(payload)
                } else {
                    java.net.URLDecoder.decode(payload, "UTF-8").toByteArray(Charsets.UTF_8)
                }
            } else data.toByteArray(Charsets.UTF_8)
            Files.write(wrapper.file.toPath(), bytes)
        }
    }
}
