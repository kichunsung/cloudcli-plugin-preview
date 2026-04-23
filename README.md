# Preview Plugin

External preview panel for local dev servers.

Author: `skc`

## Install

Copy the plugin directory into the local plugin path:

```bash
cp -R plugins/preview ~/.claude-code-ui/plugins/preview
```

Then restart Claude Code UI.

## Usage

- Enter `5173` to preview the server's own `127.0.0.1:5173` through the plugin proxy.
- Enter `localhost:3000` or `http://127.0.0.1:3000` to proxy another local target.
- Enter a full `https://...` URL to load an external domain directly.

## Notes

- Local and private-network targets are proxied by the plugin's own `server.cjs`.
- External domains are loaded directly in the iframe and may still be blocked by `X-Frame-Options` or `frame-ancestors`.
- The host app must support plugin RPC under `/api/plugins/:name/rpc/*` and plugin WebSocket proxying under `/plugin-ws/:pluginName/*`.
