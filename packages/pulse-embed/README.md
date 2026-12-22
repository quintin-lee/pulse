# `@pulse/embed`

Zero-dependency `<pulse-embed>` Web Component and URL builder for embedding interactive Pulse MCU simulations into docs, courseware, blogs, and Markdown sites.

## Usage

### Web Component

```html
<script type="module" src="./packages/pulse-embed/src/index.js"></script>

<pulse-embed
  id="demo"
  src="https://pulse.example.com/"
  board="classic-stc89c52"
  example="blink-led"
  autorun
  height="520px"
></pulse-embed>

<script type="module">
  const el = document.getElementById("demo");
  el.addEventListener("pulse-ready", (e) => console.log("ready:", e.detail));
  el.addEventListener("pulse-uart", (e) => console.log("uart:", e.detail.text));
  el.addEventListener("pulse-state", (e) => console.log("state:", e.detail));
  // Control methods: el.run(), el.pause(), el.reset(), el.sendUart("hi\n"),
  // el.loadHex(hex, true), el.loadBoard("display-lab"), el.loadExample("uart-echo-keypad")
</script>
```

### Query Parameters

| Param | Default (when `embed=1`) | Description |
| --- | --- | --- |
| `embed=1` | — | Enables compact embed workbench mode |
| `board=<presetId>` | preset default | Initial board preset |
| `example=<exampleId>` | none | Auto-load built-in example firmware |
| `autorun=1` | `0` | Start simulation automatically after ready |
| `hideDebug=0\|1` | `1` | Hide right debug pane & bottom drawer |
| `hideToolbar=1` | `0` | Hide compact embed top bar |
| `mode=kids\|pro` | stored mode | Initial UI mode |
