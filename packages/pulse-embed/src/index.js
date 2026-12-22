/**
 * Build a normalized Pulse embed URL with `?embed=1` and optional parameters.
 * @param {string} baseUrl
 * @param {{
 *   board?: string;
 *   example?: string;
 *   autorun?: boolean;
 *   hideDebug?: boolean;
 *   hideToolbar?: boolean;
 *   mode?: "pro" | "kids" | "classroom" | "expert";
 * }} [options]
 * @returns {string}
 */
export function buildEmbedUrl(baseUrl, options = {}) {
  const url = new URL(baseUrl, "http://localhost");
  url.searchParams.set("embed", "1");

  if (options.board && options.board.trim()) {
    url.searchParams.set("board", options.board.trim());
  }
  if (options.example && options.example.trim()) {
    url.searchParams.set("example", options.example.trim());
  }
  if (options.autorun) {
    url.searchParams.set("autorun", "1");
  }
  if (options.hideDebug === false) {
    url.searchParams.set("hideDebug", "0");
  } else if (options.hideDebug === true) {
    url.searchParams.set("hideDebug", "1");
  }
  if (options.hideToolbar) {
    url.searchParams.set("hideToolbar", "1");
  }
  if (options.mode && options.mode.trim()) {
    url.searchParams.set("mode", options.mode.trim());
  }

  // Keep relative URLs relative when the caller passed one.
  const isAbsolute = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(baseUrl);
  if (isAbsolute) {
    return url.toString();
  }
  return `${url.pathname}${url.search}${url.hash}`;
}

function parseBoolAttr(val) {
  if (val === null) return undefined;
  const v = val.trim().toLowerCase();
  if (v === "" || v === "1" || v === "true") return true;
  if (v === "0" || v === "false") return false;
  return undefined;
}

const OBSERVED_ATTRS = [
  "src",
  "board",
  "example",
  "autorun",
  "hide-debug",
  "hide-toolbar",
  "mode",
  "width",
  "height",
];

/** @type {typeof HTMLElement | null} */
export let PulseEmbedElement = null;

if (typeof HTMLElement !== "undefined") {
  class _PulseEmbedElement extends HTMLElement {
    static get observedAttributes() {
      return OBSERVED_ATTRS;
    }

    constructor() {
      super();
      this._shadow = this.attachShadow({ mode: "open" });
      this._iframe = document.createElement("iframe");
      this._iframe.setAttribute("allow", "autoplay; clipboard-write");
      this._iframe.setAttribute("loading", "lazy");
      this._iframe.style.border = "0";
      this._iframe.style.display = "block";
      this._iframe.style.width = "100%";
      this._iframe.style.height = "100%";
      this._iframe.style.borderRadius = "inherit";
      this._shadow.appendChild(this._iframe);
      this._onMessage = (ev) => this._handleMessage(ev);
    }

    connectedCallback() {
      this._applyLayout();
      this._syncSrc();
      window.addEventListener("message", this._onMessage);
    }

    disconnectedCallback() {
      window.removeEventListener("message", this._onMessage);
    }

    attributeChangedCallback(name) {
      if (name === "width" || name === "height") {
        this._applyLayout();
      } else {
        this._syncSrc();
      }
    }

    _applyLayout() {
      const width = this.getAttribute("width") || "100%";
      const height = this.getAttribute("height") || "480px";
      this.style.display = this.style.display || "block";
      this.style.width = width;
      this.style.height = height;
    }

    _syncSrc() {
      const base = this.getAttribute("src") || "/";
      const next = buildEmbedUrl(base, {
        board: this.getAttribute("board") || undefined,
        example: this.getAttribute("example") || undefined,
        autorun: parseBoolAttr(this.getAttribute("autorun")) === true,
        hideDebug: parseBoolAttr(this.getAttribute("hide-debug")),
        hideToolbar: parseBoolAttr(this.getAttribute("hide-toolbar")) === true,
        mode: this.getAttribute("mode") || undefined,
      });
      if (this._iframe.getAttribute("src") !== next) {
        this._iframe.setAttribute("src", next);
      }
    }

    _handleMessage(ev) {
      if (this._iframe.contentWindow && ev.source !== this._iframe.contentWindow) return;
      const data = ev.data;
      if (!data || typeof data !== "object" || data.source !== "pulse-embed") return;
      const eventName =
        data.type === "ready"
          ? "pulse-ready"
          : data.type === "uartTx"
            ? "pulse-uart"
            : data.type === "runState"
              ? "pulse-state"
              : null;
      if (!eventName) return;
      this.dispatchEvent(
        new CustomEvent(eventName, {
          detail: data.payload ?? {},
          bubbles: true,
          composed: true,
        }),
      );
    }

    _post(type, payload = {}) {
      const win = this._iframe.contentWindow;
      if (!win) return;
      win.postMessage({ source: "pulse-embed-host", type, payload }, "*");
    }

    run() {
      this._post("run");
    }

    pause() {
      this._post("pause");
    }

    reset() {
      this._post("reset");
    }

    sendUart(textOrBytes) {
      if (typeof textOrBytes === "string") {
        this._post("sendUart", { text: textOrBytes });
      } else {
        this._post("sendUart", { bytes: Array.from(textOrBytes) });
      }
    }

    loadHex(hex, autorun = false) {
      this._post("loadHex", { hex, autorun });
    }

    loadBoard(boardId) {
      this._post("loadBoard", { boardId });
    }

    loadExample(exampleId) {
      this._post("loadExample", { exampleId });
    }
  }

  PulseEmbedElement = _PulseEmbedElement;

  if (typeof customElements !== "undefined" && !customElements.get("pulse-embed")) {
    customElements.define("pulse-embed", _PulseEmbedElement);
  }
}
