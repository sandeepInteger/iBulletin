/* Integer AI chat UI — plain JavaScript, no build step. */
(() => {
  const $ = (sel, el = document) => el.querySelector(sel);
  const $$ = (sel, el = document) => [...el.querySelectorAll(sel)];

  const els = {
    sidebar: $("#sidebar"), history: $("#history"), newChat: $("#newChatBtn"), menu: $("#menuBtn"),
    title: $("#convTitle"), depth: $("#depth"), scroller: $("#scroller"), welcome: $("#welcome"),
    thread: $("#thread"), form: $("#composer"), input: $("#input"), send: $("#sendBtn"), stop: $("#stopBtn"),
    attach: $("#attachBtn"), fileInput: $("#fileInput"), chips: $("#fileChips"), dropzone: $("#dropzone"),
    keyBanner: $("#keyBanner"), nudge: $("#profileNudge"), toast: $("#toast"),
    modal: $("#settingsModal"), settingsForm: $("#settingsForm"), saveSettings: $("#saveSettings"),
  };

  const state = {
    convId: null,
    files: [],
    sending: false,
    controller: null,
    settings: null,
    status: null,
    lastPrompt: null,
  };

  // ───────── Icons ─────────
  const ICON = {
    search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg>',
    read: '<svg viewBox="0 0 24 24"><path d="M4 19.5A2.5 2.5 0 016.5 17H20V3H6.5A2.5 2.5 0 004 5.5v14zM4 19.5A2.5 2.5 0 006.5 22H20v-5"/></svg>',
    results: '<svg viewBox="0 0 24 24"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 01-2 2H5a2 2 0 01-2-2V5a2 2 0 012-2h11"/></svg>',
    file: '<svg viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><path d="M14 2v6h6"/></svg>',
    company: '<svg viewBox="0 0 24 24"><path d="M3 21h18M5 21V7l7-4 7 4v14M9 9h1m4 0h1M9 13h1m4 0h1M9 17h1m4 0h1"/></svg>',
    memory: '<svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h10M4 18h6"/></svg>',
    check: '<svg viewBox="0 0 24 24"><path d="M20 6L9 17l-5-5"/></svg>',
    chev: '<svg class="chev" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>',
    copy: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>',
    download: '<svg viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3"/></svg>',
    print: '<svg viewBox="0 0 24 24"><path d="M6 9V2h12v7M6 18H4a2 2 0 01-2-2v-5a2 2 0 012-2h16a2 2 0 012 2v5a2 2 0 01-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>',
    trash: '<svg viewBox="0 0 24 24"><path d="M3 6h18M8 6V4a2 2 0 012-2h4a2 2 0 012 2v2m3 0v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6"/></svg>',
    x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
    alert: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><path d="M12 8v4m0 4h.01"/></svg>',
    star: '<svg viewBox="0 0 32 32"><circle cx="16" cy="16" r="11.5" stroke-width="1.6" opacity=".5"/><path d="M16 9.5v13" stroke-width="2.8"/><circle cx="24.1" cy="7.9" r="2.3" fill="currentColor" stroke="none"/></svg>',
  };

  const FILE_BADGE = { slides: "PPT", pdf: "PDF", doc: "DOC", image: "IMG", text: "TXT" };
  const fileKind = (name) => {
    const ext = name.split(".").pop().toLowerCase();
    if (["ppt", "pptx"].includes(ext)) return "slides";
    if (ext === "pdf") return "pdf";
    if (["doc", "docx"].includes(ext)) return "doc";
    if (["png", "jpg", "jpeg", "gif", "webp"].includes(ext)) return "image";
    return "text";
  };

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  // ───────── Markdown rendering ─────────
  marked.setOptions({ gfm: true, breaks: false });
  // ==text== -> <mark>: the agent highlights the few facts that matter most.
  marked.use({
    extensions: [{
      name: "mark",
      level: "inline",
      start: (src) => src.indexOf("=="),
      tokenizer(src) {
        const m = /^==(?!\s)([^=\n]+?)==/.exec(src);
        if (m) return { type: "mark", raw: m[0], tokens: this.lexer.inlineTokens(m[1]) };
      },
      renderer(token) {
        return `<mark>${this.parser.parseInline(token.tokens)}</mark>`;
      },
    }],
  });
  DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    if (node.tagName === "A") {
      node.setAttribute("target", "_blank");
      node.setAttribute("rel", "noopener noreferrer");
    }
  });

  // Hide the trailing <followups> line (also while it is half-streamed).
  function visibleText(raw) {
    let t = raw.replace(/<followups>[\s\S]*$/, "");
    const lt = t.lastIndexOf("<");
    if (lt !== -1 && "<followups>".startsWith(t.slice(lt))) t = t.slice(0, lt);
    return t;
  }

  function renderMarkdown(el, raw) {
    el.innerHTML = DOMPurify.sanitize(marked.parse(visibleText(raw)));
    // Highlight the "In short" section as a summary callout.
    const first = $$("h2", el).find((h) => /^in short\b/i.test(h.textContent.trim()));
    if (first) {
      const box = document.createElement("div");
      box.className = "tldr";
      first.before(box);
      let n = first;
      while (n && !(n !== first && /^H[12]$/.test(n.tagName))) {
        const next = n.nextElementSibling;
        box.appendChild(n);
        n = next;
      }
    }
    el.classList.toggle("short", !$("h2", el));
  }

  // ───────── Helpers ─────────
  let toastTimer;
  function toast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.add("hidden"), 2400);
  }

  function nearBottom() {
    const s = els.scroller;
    return s.scrollHeight - s.scrollTop - s.clientHeight < 160;
  }
  function scrollToBottom(force) {
    if (force || nearBottom()) els.scroller.scrollTop = els.scroller.scrollHeight;
  }

  async function api(path, opts = {}) {
    const res = await fetch(path, {
      ...opts,
      headers: opts.body && !(opts.body instanceof FormData) ? { "Content-Type": "application/json" } : undefined,
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.statusText);
    return res.json();
  }

  function showWelcome(show) {
    els.welcome.classList.toggle("hidden", !show);
    els.thread.classList.toggle("hidden", show);
  }

  function setSending(on) {
    state.sending = on;
    els.send.classList.toggle("hidden", on);
    els.stop.classList.toggle("hidden", !on);
    updateSendEnabled();
  }
  function updateSendEnabled() {
    els.send.disabled = !els.input.value.trim() && !state.files.length;
  }

  // ───────── Sidebar / history ─────────
  async function loadHistory() {
    const items = await api("/api/conversations").catch(() => []);
    els.history.innerHTML = items.length ? "" : '<div class="h-empty">Your research will appear here.</div>';
    for (const it of items) {
      const b = document.createElement("button");
      b.className = "h-item" + (it.id === state.convId ? " active" : "");
      b.innerHTML = `<span class="h-text">${esc(it.title)}</span><span class="h-del" title="Delete">${ICON.trash}</span>`;
      b.addEventListener("click", (e) => {
        if (e.target.closest(".h-del")) return deleteConv(it.id);
        openConversation(it.id);
      });
      els.history.appendChild(b);
    }
  }

  async function deleteConv(id) {
    if (!confirm("Delete this conversation?")) return;
    await api(`/api/conversations/${id}`, { method: "DELETE" });
    if (id === state.convId) newChat();
    loadHistory();
  }

  // How much of the chat's context is used. Earlier turns are summarized automatically
  // when it reaches ctx.compactAt; the bar shows how close the chat is to that point.
  function showContext(ctx) {
    const box = $("#ctxMeter");
    if (!ctx || !ctx.tokens) return box.classList.add("hidden");
    const k = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.max(1, Math.round(n / 1e3))}K`);
    const pct = Math.min(100, Math.round((ctx.tokens / ctx.compactAt) * 100));
    box.classList.remove("hidden");
    box.classList.toggle("warn", pct >= 80);
    $(".ctx-fill", box).style.width = `${pct}%`;
    $(".ctx-label", box).textContent = ctx.summarized ? `${k(ctx.tokens)} · summarized` : k(ctx.tokens);
    box.title =
      `This chat uses about ${k(ctx.tokens)} tokens of context (the model can hold ${k(ctx.limit)}).\n` +
      `At ${k(ctx.compactAt)} the earlier part is summarized automatically so answers stay fast and focused.` +
      (ctx.summarized ? "\nEarlier parts of this chat have already been summarized." : "") +
      "\nFor a new topic, a new chat gives the best results.";
  }

  function newChat() {
    if (state.sending) state.controller?.abort();
    state.convId = null;
    history.replaceState(null, "", location.pathname);
    els.thread.innerHTML = "";
    els.title.textContent = "New chat";
    showContext(null);
    showWelcome(true);
    loadHistory();
    els.sidebar.classList.remove("open");
    els.input.focus();
  }

  async function openConversation(id) {
    if (state.sending) state.controller?.abort();
    const conv = await api(`/api/conversations/${id}`).catch(() => null);
    if (!conv) return toast("Couldn't open that conversation");
    state.convId = conv.id;
    history.replaceState(null, "", `#c=${conv.id}`);
    els.title.textContent = conv.title;
    showContext(conv.context);
    els.thread.innerHTML = "";
    showWelcome(false);
    for (const t of conv.turns) {
      if (t.role === "user") addUserMessage(t.text, t.attachments);
      else {
        const bot = createBotMessage();
        bot.restore(t);
      }
    }
    loadHistory();
    els.sidebar.classList.remove("open");
    requestAnimationFrame(() => scrollToBottom(true));
  }

  // ───────── Messages ─────────
  function attachmentHtml(a) {
    return `<div class="att"><span class="att-ico ${a.kind}">${FILE_BADGE[a.kind] || "FILE"}</span><div><b>${esc(a.name)}</b><small>${esc(a.detail || "")}</small></div></div>`;
  }

  function addUserMessage(text, attachments = []) {
    const div = document.createElement("div");
    div.className = "msg msg-user";
    div.innerHTML =
      (attachments.length ? `<div class="att-row">${attachments.map(attachmentHtml).join("")}</div>` : "") +
      (text ? `<div class="bubble">${esc(text)}</div>` : "");
    els.thread.appendChild(div);
  }

  function createBotMessage() {
    const root = document.createElement("div");
    root.className = "msg msg-bot";
    root.innerHTML = `
      <div class="avatar">${ICON.star}</div>
      <div class="bot-body">
        <div class="activity hidden">
          <button class="activity-head"><span class="spinner"></span><span class="activity-title">Getting started…</span><span class="activity-sub"></span>${ICON.chev}</button>
          <ol class="steps"></ol>
        </div>
        <div class="thinking"><span class="dots"><span></span><span></span><span></span></span><span class="thinking-text">Understanding your request…</span></div>
        <div class="answer hidden"></div>
        <div class="sources hidden"><div class="sources-title">Sources</div><div class="source-list"></div></div>
        <div class="actions hidden"></div>
        <div class="followups"></div>
      </div>`;
    els.thread.appendChild(root);

    const activity = $(".activity", root);
    const head = $(".activity-head", root);
    const steps = $(".steps", root);
    const thinking = $(".thinking", root);
    const answer = $(".answer", root);
    let raw = "";
    let stepCount = 0;
    let searchCount = 0;
    let frame = 0;

    head.addEventListener("click", () => activity.classList.toggle("open"));

    function addStep(s) {
      activity.classList.remove("hidden");
      if (!stepCount) activity.classList.add("open"); // show live progress while researching
      stepCount++;
      if (s.kind === "search") searchCount++;
      const li = document.createElement("li");
      li.className = `step ${s.kind}`;
      li.innerHTML = `${ICON[s.kind] || ICON.results}<div>${esc(s.text)}${
        s.domains?.length ? `<div class="step-domains">${s.domains.map((d) => `<span class="domain">${esc(d)}</span>`).join("")}</div>` : ""
      }</div>`;
      steps.appendChild(li);
      $(".activity-title", root).textContent = s.kind === "search" || s.kind === "read" ? s.text : "Researching…";
      $(".thinking-text", root).textContent = "Researching…";
      scrollToBottom();
    }

    function summarizeActivity() {
      if (!stepCount) return;
      head.querySelector(".spinner")?.replaceWith(Object.assign(document.createElement("span"), { className: "done-dot", innerHTML: ICON.check }));
      $(".activity-title", root).textContent = searchCount
        ? `Researched the web · ${searchCount} search${searchCount === 1 ? "" : "es"}`
        : "Research steps";
      activity.classList.remove("open");
    }

    function render() {
      frame = 0;
      renderMarkdown(answer, raw);
      scrollToBottom();
    }

    function appendText(t) {
      if (!raw) {
        thinking.classList.add("hidden");
        answer.classList.remove("hidden");
        answer.classList.add("cursor");
        summarizeActivity();
      }
      raw += t;
      frame ||= requestAnimationFrame(render);
    }

    function showSources(sources, kind) {
      if (!sources?.length) return;
      const box = $(".sources", root);
      $(".sources-title", box).textContent = kind === "reviewed" ? "Sources reviewed" : "Sources";
      $(".source-list", box).innerHTML = sources
        .map((s) => `<a class="source" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer"><span class="source-n">${s.n}</span><div style="min-width:0"><div class="source-t">${esc(s.title)}</div><div class="source-d">${esc(s.domain)}</div></div></a>`)
        .join("");
      box.classList.remove("hidden");
    }

    function showFollowups(list) {
      const box = $(".followups", root);
      box.innerHTML = "";
      for (const f of list || []) {
        const b = document.createElement("button");
        b.className = "fu";
        b.textContent = f;
        b.addEventListener("click", () => send(f));
        box.appendChild(b);
      }
    }

    function showActions(sources) {
      const bar = $(".actions", root);
      bar.innerHTML = `
        <button class="act" data-a="copy">${ICON.copy}Copy</button>
        <button class="act" data-a="pdf">${ICON.print}Save as PDF</button>
        <button class="act" data-a="md">${ICON.download}Download</button>`;
      bar.classList.remove("hidden");
      bar.addEventListener("click", async (e) => {
        const a = e.target.closest(".act")?.dataset.a;
        if (a === "copy") {
          await navigator.clipboard.writeText(answer.innerText);
          toast("Copied to clipboard");
        } else if (a === "md") {
          downloadMarkdown(raw, sources);
        } else if (a === "pdf") {
          printAnswer(answer, $(".sources", root));
        }
      });
    }

    function finish({ followups, sources, sourcesKind }) {
      if (frame) cancelAnimationFrame(frame), render();
      answer.classList.remove("cursor");
      thinking.classList.add("hidden");
      summarizeActivity();
      // Remove the hidden line from the stored text once the stream is done.
      raw = visibleText(raw).trimEnd();
      renderMarkdown(answer, raw);
      showSources(sources, sourcesKind);
      showActions(sources);
      showFollowups(followups);
      scrollToBottom();
    }

    function fail(message, retryable = true) {
      answer.classList.remove("cursor");
      thinking.classList.add("hidden");
      summarizeActivity();
      const card = document.createElement("div");
      card.className = "error-card";
      card.innerHTML = `${ICON.alert}<div>${esc(message)}</div>${retryable && state.lastPrompt ? '<button class="retry">Try again</button>' : ""}`;
      $(".retry", card)?.addEventListener("click", () => {
        root.remove();
        const prev = els.thread.lastElementChild; // the user message we are retrying
        if (prev?.classList.contains("msg-user")) prev.remove();
        send(state.lastPrompt.text, state.lastPrompt.files);
      });
      $(".bot-body", root).appendChild(card);
    }

    function restore(turn) {
      for (const s of turn.activity || []) addStep(s);
      raw = "";
      appendText(turn.text || "");
      finish(turn);
    }

    return { addStep, appendText, finish, fail, restore, setStatus: (t) => ($(".thinking-text", root).textContent = t) };
  }

  // ───────── Export ─────────
  function toPlainMarkdown(raw, sources) {
    let md = raw.replace(/<sup class="cite"><a[^>]*>(\d+)<\/a><\/sup>/g, "[$1]");
    if (sources?.length) md += "\n\n## Sources\n" + sources.map((s) => `${s.n}. [${s.title}](${s.url})`).join("\n");
    return md;
  }

  function downloadMarkdown(raw, sources) {
    const blob = new Blob([toPlainMarkdown(raw, sources)], { type: "text/markdown" });
    const a = Object.assign(document.createElement("a"), {
      href: URL.createObjectURL(blob),
      download: `${(els.title.textContent || "research").replace(/[^\w\- ]+/g, "").slice(0, 50).trim() || "research"}.md`,
    });
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function printAnswer(answerEl, sourcesEl) {
    const w = window.open("", "_blank");
    if (!w) return toast("Allow pop-ups to save as PDF");
    const sources = sourcesEl.classList.contains("hidden") ? "" : sourcesEl.outerHTML;
    w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(els.title.textContent)}</title>
      <link rel="stylesheet" href="${location.origin}/styles.css">
      <style>body{background:#fff;padding:32px 40px;max-width:900px;margin:auto}.answer{border:0;box-shadow:none;padding:0}
      .doc-head{border-bottom:2px solid #191919;padding-bottom:12px;margin-bottom:8px}.doc-head h1{margin:0;font-size:22px}.doc-head div{color:#8a8ea3;font-size:13px}
      .source{break-inside:avoid}</style></head><body class="print-doc">
      <div class="doc-head"><h1>${esc(els.title.textContent)}</h1><div>${esc(state.status?.assistantName || "Integer AI")} research brief · ${new Date().toLocaleDateString()}</div></div>
      <div class="answer">${answerEl.innerHTML}</div>${sources}</body></html>`);
    w.document.close();
    w.addEventListener("load", () => setTimeout(() => w.print(), 200));
  }

  // ───────── Sending ─────────
  async function send(text, filesOverride) {
    text = (text ?? "").trim();
    const files = filesOverride ?? state.files;
    if (state.sending || (!text && !files.length)) return;

    state.lastPrompt = { text, files };
    showWelcome(false);
    addUserMessage(text, files.map((f) => ({ name: f.name, kind: fileKind(f.name), detail: prettySize(f.size) })));
    const bot = createBotMessage();
    if (files.length) bot.setStatus("Reading your files…");
    scrollToBottom(true);

    els.input.value = "";
    autoGrow();
    state.files = [];
    renderChips();
    setSending(true);

    const fd = new FormData();
    if (state.convId) fd.append("conversationId", state.convId);
    fd.append("message", text);
    for (const f of files) fd.append("files", f, f.name);

    state.controller = new AbortController();
    let finished = false;
    try {
      const res = await fetch("/api/chat", { method: "POST", body: fd, signal: state.controller.signal });
      if (!res.ok || !res.body) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "The server didn't respond.");
      }
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        let i;
        while ((i = buf.indexOf("\n\n")) !== -1) {
          const chunk = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const type = chunk.match(/^event: (.*)$/m)?.[1];
          const data = JSON.parse(chunk.match(/^data: (.*)$/m)?.[1] || "{}");
          if (type === "conversation") {
            const isNew = state.convId !== data.id;
            state.convId = data.id;
            history.replaceState(null, "", `#c=${data.id}`);
            if (isNew) els.title.textContent = text.slice(0, 70) || files[0]?.name || "New chat";
          } else if (type === "activity") bot.addStep(data);
          else if (type === "writing") bot.setStatus("Writing your briefing…");
          else if (type === "text") bot.appendText(data.text);
          else if (type === "done") {
            finished = true;
            bot.finish(data);
            if (data.title) els.title.textContent = data.title;
            showContext(data.context);
          } else if (type === "error") {
            finished = true;
            bot.fail(data.message);
          }
        }
      }
      if (!finished) bot.fail("The connection closed before the answer finished.");
    } catch (err) {
      if (err.name === "AbortError") bot.fail("Stopped. Nothing from this answer was saved.", true);
      else bot.fail(err.message || "Couldn't reach the server.");
    } finally {
      setSending(false);
      state.controller = null;
      loadHistory();
    }
  }

  // ───────── Composer ─────────
  function autoGrow() {
    els.input.style.height = "auto";
    els.input.style.height = Math.min(els.input.scrollHeight, 220) + "px";
    updateSendEnabled();
  }

  const prettySize = (n) => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);

  function addFiles(list) {
    const accepted = state.status?.acceptedExtensions || [];
    for (const f of list) {
      const ext = "." + f.name.split(".").pop().toLowerCase();
      if (accepted.length && !accepted.includes(ext)) {
        toast(ext === ".ppt" || ext === ".doc" ? `Please save "${f.name}" as .pptx/.docx or PDF first` : `"${f.name}" isn't a supported file type`);
        continue;
      }
      if (f.size > 30e6) { toast(`"${f.name}" is larger than 30 MB`); continue; }
      if (state.files.length >= 5) { toast("You can attach up to 5 files"); break; }
      state.files.push(f);
    }
    renderChips();
    els.input.focus();
  }

  function renderChips() {
    els.chips.innerHTML = "";
    state.files.forEach((f, i) => {
      const k = fileKind(f.name);
      const chip = document.createElement("div");
      chip.className = "chip";
      chip.innerHTML = `<span class="att-ico ${k}">${FILE_BADGE[k]}</span><span>${esc(f.name)}</span><button type="button" aria-label="Remove">${ICON.x}</button>`;
      $("button", chip).addEventListener("click", () => {
        state.files.splice(i, 1);
        renderChips();
      });
      els.chips.appendChild(chip);
    });
    updateSendEnabled();
  }

  els.input.addEventListener("input", autoGrow);
  els.input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      send(els.input.value);
    }
  });
  els.form.addEventListener("submit", (e) => {
    e.preventDefault();
    send(els.input.value);
  });
  els.stop.addEventListener("click", () => state.controller?.abort());
  els.attach.addEventListener("click", () => els.fileInput.click());
  els.fileInput.addEventListener("change", () => {
    addFiles(els.fileInput.files);
    els.fileInput.value = "";
  });

  // Drag & drop anywhere on the page
  let dragDepth = 0;
  const settingsOpen = () => !els.modal.classList.contains("hidden");
  window.addEventListener("dragenter", (e) => {
    if (![...e.dataTransfer.types].includes("Files") || settingsOpen()) return;
    dragDepth++;
    els.dropzone.classList.remove("hidden");
  });
  window.addEventListener("dragleave", () => {
    if (--dragDepth <= 0) { dragDepth = 0; els.dropzone.classList.add("hidden"); }
  });
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    dragDepth = 0;
    els.dropzone.classList.add("hidden");
    if (!e.dataTransfer.files.length) return;
    // Files dropped while Settings is open become company documents.
    if (settingsOpen()) {
      switchTab("docs");
      uploadDocs(e.dataTransfer.files);
    } else addFiles(e.dataTransfer.files);
  });

  // Paste images/files straight into the composer
  els.input.addEventListener("paste", (e) => {
    const files = [...(e.clipboardData?.files || [])];
    if (files.length) { e.preventDefault(); addFiles(files); }
  });

  // Welcome examples
  $$(".example").forEach((b) =>
    b.addEventListener("click", () => {
      if (b.dataset.upload) return els.fileInput.click();
      els.input.value = b.dataset.prompt;
      autoGrow();
      els.input.focus();
    })
  );

  els.newChat.addEventListener("click", newChat);
  els.menu.addEventListener("click", () => els.sidebar.classList.toggle("open"));

  // ───────── Research depth ─────────
  function paintDepth(d) {
    $$("button", els.depth).forEach((b) => b.classList.toggle("active", b.dataset.depth === d));
  }
  els.depth.addEventListener("click", async (e) => {
    const d = e.target.closest("button")?.dataset.depth;
    if (!d) return;
    paintDepth(d);
    state.settings = await api("/api/settings", { method: "PUT", body: JSON.stringify({ researchDepth: d }) });
    toast(`Research depth: ${d[0].toUpperCase() + d.slice(1)}`);
  });

  // ───────── Settings modal ─────────
  function openSettings(tab = "company") {
    const s = state.settings;
    for (const el of $$("[name]", els.settingsForm)) {
      if (el.name.startsWith("company.")) el.value = s.company[el.name.slice(8)] || "";
      else if (el.type === "radio") el.checked = el.value === s[el.name];
      else el.value = s[el.name] ?? "";
    }
    $("#modelName").textContent = state.status?.model || "–";
    const n = state.status?.companyToolCount || 0;
    $("#toolsCount").textContent = n ? `${n} built-in code tool${n === 1 ? "" : "s"} are also active (src/companyTools.js).` : "";
    switchTab(tab);
    loadDocs().catch(() => {});
    $("#savedMsg").classList.add("hidden");
    els.modal.classList.remove("hidden");
    setTimeout(() => $("input", els.settingsForm)?.focus(), 50);
  }
  function closeSettings() { els.modal.classList.add("hidden"); }
  function switchTab(tab) {
    $$(".tab", els.modal).forEach((t) => t.classList.toggle("active", t.dataset.tab === tab));
    $$(".tab-panel", els.modal).forEach((p) => p.classList.toggle("hidden", p.dataset.panel !== tab));
    if (tab === "data") loadMcp();
  }

  // ───────── Connected systems (MCP) ─────────
  const mcpEls = { list: $("#mcpList"), add: $("#mcpAdd"), connect: $("#mcpConnect"), error: $("#mcpAddError") };
  const REFRESH = '<svg viewBox="0 0 24 24"><path d="M23 4v6h-6M1 20v-6h6"/><path d="M3.5 9a9 9 0 0114.9-3.4L23 10M1 14l4.6 4.4A9 9 0 0020.5 15"/></svg>';
  let mcpServers = [];

  async function loadMcp() {
    if (!mcpServers.length) mcpEls.list.innerHTML = '<div class="mcp-empty">Checking connections…</div>';
    try {
      mcpServers = await api("/api/mcp");
      renderMcp();
    } catch (err) {
      mcpEls.list.innerHTML = `<div class="mcp-empty">Couldn't load systems: ${esc(err.message)}</div>`;
    }
  }

  function mcpCard(s) {
    const enabledTools = s.tools.filter((t) => t.enabled).length;
    const statusText = {
      connected: `Connected · ${enabledTools} of ${s.tools.length} tools in use`,
      error: "Can't connect",
      off: "Switched off",
      not_connected: "Not connected yet",
      connecting: "Connecting…",
    }[s.status];
    const card = document.createElement("div");
    card.className = "mcp-card";
    card.dataset.id = s.id;
    card.innerHTML = `
      <div class="mcp-head">
        <span class="mcp-dot ${s.status}"></span>
        <div class="mcp-meta">
          <div class="mcp-name">${esc(s.name)}${s.source === "file" ? '<span class="badge">mcp-servers.json</span>' : ""}${s.type === "stdio" ? '<span class="badge">local</span>' : ""}</div>
          <div class="mcp-sub">${statusText}${s.description ? ` · ${esc(s.description)}` : ""}</div>
          <div class="mcp-addr" title="${esc(s.address)}">${esc(s.address)}</div>
        </div>
        <div class="mcp-actions">
          ${s.enabled ? `<button type="button" class="icon-btn" data-act="reconnect" title="Reconnect and refresh tools">${REFRESH}</button>` : ""}
          ${s.source === "ui" ? `<button type="button" class="icon-btn" data-act="remove" title="Remove">${ICON.trash}</button>` : ""}
          <label class="switch" title="${s.enabled ? "Switch off" : "Switch on"}"><input type="checkbox" data-act="toggle" ${s.enabled ? "checked" : ""}/><span></span></label>
        </div>
      </div>
      ${s.error && s.enabled ? `<div class="mcp-err">${esc(s.error)}</div>` : ""}
      ${s.tools.length ? `
        <button type="button" class="mcp-tools-toggle">Choose which tools the assistant may use${ICON.chev}</button>
        <div class="mcp-tools">${s.tools
          .map((t) => `<label class="mcp-tool"><input type="checkbox" data-tool="${esc(t.name)}" ${t.enabled ? "checked" : ""}/>
              <div><b>${esc(t.title)}</b> ${t.mayChangeData ? '<span class="badge warn" title="The server does not mark this tool as read-only">may change data</span>' : ""}
              <small>${esc(t.description.slice(0, 220))}</small></div></label>`)
          .join("")}</div>` : ""}`;
    return card;
  }

  function renderMcp() {
    mcpEls.list.innerHTML = "";
    if (!mcpServers.length) {
      mcpEls.list.innerHTML = '<div class="mcp-empty">No systems connected yet. Connect one below.</div>';
      mcpEls.add.open = true;
      return;
    }
    for (const s of mcpServers) mcpEls.list.appendChild(mcpCard(s));
  }

  function replaceServer(updated) {
    mcpServers = mcpServers.map((s) => (s.id === updated.id ? updated : s));
    const old = $(`.mcp-card[data-id="${CSS.escape(updated.id)}"]`, mcpEls.list);
    const wasOpen = old?.classList.contains("open");
    const card = mcpCard(updated);
    if (wasOpen) card.classList.add("open");
    old ? old.replaceWith(card) : mcpEls.list.appendChild(card);
  }

  function markConnecting(card) {
    const dot = $(".mcp-dot", card);
    dot.className = "mcp-dot connecting";
    $(".mcp-sub", card).textContent = "Connecting…";
  }

  mcpEls.list.addEventListener("click", async (e) => {
    const card = e.target.closest(".mcp-card");
    if (!card) return;
    const id = card.dataset.id;
    if (e.target.closest(".mcp-tools-toggle")) return card.classList.toggle("open");

    const act = e.target.closest("[data-act]")?.dataset.act;
    try {
      if (act === "reconnect") {
        markConnecting(card);
        replaceServer(await api(`/api/mcp/${encodeURIComponent(id)}/reconnect`, { method: "POST" }));
      } else if (act === "remove") {
        if (!confirm("Remove this system? The assistant will no longer use it.")) return;
        await api(`/api/mcp/${encodeURIComponent(id)}`, { method: "DELETE" });
        mcpServers = mcpServers.filter((s) => s.id !== id);
        renderMcp();
        loadStatus();
      }
    } catch (err) {
      toast(err.message);
      loadMcp();
    }
  });

  mcpEls.list.addEventListener("change", async (e) => {
    const card = e.target.closest(".mcp-card");
    if (!card) return;
    const id = card.dataset.id;
    try {
      if (e.target.dataset.act === "toggle") {
        if (e.target.checked) markConnecting(card);
        replaceServer(await api(`/api/mcp/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ enabled: e.target.checked }) }));
        loadStatus();
      } else if (e.target.dataset.tool) {
        const disabledTools = $$("[data-tool]", card).filter((c) => !c.checked).map((c) => c.dataset.tool);
        replaceServer(await api(`/api/mcp/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ disabledTools }) }));
      }
    } catch (err) {
      toast(err.message);
      loadMcp();
    }
  });

  mcpEls.connect.addEventListener("click", async () => {
    const body = {
      name: $("#mcpName").value,
      url: $("#mcpUrl").value,
      description: $("#mcpDesc").value,
      headers: $("#mcpHeaderName").value.trim() ? { [$("#mcpHeaderName").value.trim()]: $("#mcpHeaderValue").value } : {},
    };
    mcpEls.error.textContent = "";
    mcpEls.connect.disabled = true;
    mcpEls.connect.textContent = "Connecting…";
    try {
      const server = await api("/api/mcp", { method: "POST", body: JSON.stringify(body) });
      mcpServers.push(server);
      renderMcp();
      ["#mcpName", "#mcpUrl", "#mcpDesc", "#mcpHeaderName", "#mcpHeaderValue"].forEach((s) => ($(s).value = ""));
      mcpEls.add.open = false;
      loadStatus();
      toast(server.status === "connected" ? `${server.name} connected · ${server.tools.length} tools` : `${server.name} added, but it can't connect yet`);
    } catch (err) {
      mcpEls.error.textContent = err.message;
    } finally {
      mcpEls.connect.disabled = false;
      mcpEls.connect.textContent = "Connect & test";
    }
  });

  // ───────── Company documents ─────────
  const docEls = { btn: $("#docUploadBtn"), input: $("#docInput"), list: $("#docList"), usage: $("#docUsage") };

  async function loadDocs(errors = []) {
    const { docs, limitChars, accepted } = await api("/api/knowledge");
    docEls.input.accept = accepted.join(",");
    docEls.list.innerHTML = docs.length
      ? docs
          .map((d) => `<div class="doc-item"><span class="att-ico ${d.kind}">${FILE_BADGE[d.kind] || "FILE"}</span>
              <div class="doc-meta"><b>${esc(d.name)}</b><small>${esc(d.detail)} · added ${new Date(d.addedAt).toLocaleDateString()}</small></div>
              <button type="button" class="icon-btn" data-del="${d.id}" title="Remove">${ICON.trash}</button></div>`)
          .join("")
      : '<div class="doc-empty">No documents yet. A company overview or strategy deck is a great start.</div>';
    const used = docs.reduce((n, d) => n + d.chars, 0);
    const pct = Math.min(100, Math.round((used / limitChars) * 100));
    docEls.usage.innerHTML = docs.length
      ? `${pct}% of the document space used<div class="doc-bar"><span style="width:${pct}%"></span></div>`
      : "";
    $$(".doc-error", els.modal).forEach((e) => e.remove());
    for (const msg of errors) docEls.usage.insertAdjacentHTML("afterend", `<div class="doc-error">${esc(msg)}</div>`);
  }

  async function uploadDocs(fileList) {
    const files = [...fileList];
    if (!files.length) return;
    const fd = new FormData();
    for (const f of files.slice(0, 5)) fd.append("files", f, f.name);
    docEls.btn.classList.add("busy");
    $("b", docEls.btn).textContent = `Reading ${files.length === 1 ? "document" : `${files.length} documents`}…`;
    try {
      const res = await fetch("/api/knowledge", { method: "POST", body: fd });
      const out = await res.json();
      if (!res.ok) throw new Error(out.error || "Upload failed");
      await loadDocs(out.errors);
      if (out.added.length) toast(`Added ${out.added.length} document${out.added.length === 1 ? "" : "s"}`);
      await loadStatus();
    } catch (err) {
      await loadDocs([err.message]);
    } finally {
      docEls.btn.classList.remove("busy");
      $("b", docEls.btn).textContent = "Upload company documents";
    }
  }

  docEls.btn.addEventListener("click", () => docEls.input.click());
  docEls.input.addEventListener("change", () => {
    uploadDocs(docEls.input.files);
    docEls.input.value = "";
  });
  docEls.list.addEventListener("click", async (e) => {
    const id = e.target.closest("[data-del]")?.dataset.del;
    if (!id || !confirm("Remove this document? The assistant will stop using it.")) return;
    await api(`/api/knowledge/${id}`, { method: "DELETE" });
    await loadDocs();
    await loadStatus();
  });

  $$(".tab", els.modal).forEach((t) => t.addEventListener("click", () => switchTab(t.dataset.tab)));
  $$("[data-close]", els.modal).forEach((b) => b.addEventListener("click", closeSettings));
  els.modal.addEventListener("click", (e) => e.target === els.modal && closeSettings());
  document.addEventListener("keydown", (e) => e.key === "Escape" && closeSettings());
  $("#settingsBtn").addEventListener("click", () => openSettings());
  els.nudge.addEventListener("click", () => openSettings());
  els.settingsForm.addEventListener("submit", (e) => e.preventDefault());

  els.saveSettings.addEventListener("click", async () => {
    const body = { company: {} };
    for (const el of $$("[name]", els.settingsForm)) {
      if (el.name.startsWith("company.")) body.company[el.name.slice(8)] = el.value;
      else if (el.type === "radio") { if (el.checked) body[el.name] = el.value; }
      else body[el.name] = el.value;
    }
    try {
      state.settings = await api("/api/settings", { method: "PUT", body: JSON.stringify(body) });
      await loadStatus();
      paintDepth(state.settings.researchDepth);
      $("#savedMsg").classList.remove("hidden");
      setTimeout(closeSettings, 600);
    } catch (err) {
      toast(`Couldn't save: ${err.message}`);
    }
  });

  // ───────── Boot ─────────
  async function loadStatus() {
    state.status = await api("/api/status");
    const s = state.status;
    $("#brandName").textContent = s.assistantName;
    $("#brandSub").textContent = s.companyName ? `Research assistant · ${s.companyName}` : "Research assistant";
    document.title = s.assistantName;
    els.keyBanner.classList.toggle("hidden", s.hasKey);
    els.nudge.classList.toggle("hidden", s.companyConfigured);
    els.fileInput.accept = s.acceptedExtensions.join(",");
  }

  (async function init() {
    try {
      await loadStatus();
      state.settings = await api("/api/settings");
      paintDepth(state.settings.researchDepth);
    } catch {
      toast("Couldn't reach the server");
    }
    const linked = location.hash.match(/^#c=([a-f0-9-]{36})$/)?.[1];
    if (linked) await openConversation(linked);
    else showWelcome(true);
    loadHistory();
    autoGrow();
    els.input.focus();
  })();
})();
