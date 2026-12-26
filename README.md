# Drift UIA MCP

Drift User Interface Automation

**Let your AI use a real browser on Windows given your sensitive data is not shared with the LLM.**

https://github.com/user-attachments/assets/78442987-b72b-4b09-9880-58ec49200755

> Status: Early Version.

## What is this?

An MCP server. MCP (Model Context Protocol) is a standard way to give AI apps new tools. This one lets the AI open pages, click, type and read in Edge or Chrome.

It does not use Playwright. It reads the browser through **Windows UI Automation**, the same list of buttons and text boxes that screen readers use, and acts with real mouse and keyboard input.

## Why use it

- **Your installed browser.** No debugging port and no WebDriver.
- **Masks private values** such as card numbers and bank balances before the AI sees them.
- **Asks first** before clicking buttons like Buy, Delete or Send.
- **Easy on tokens.** 7 tools, lists only what is on screen, and after an action sends only what changed.

## Quick start

You need Windows 10 or 11, Node.js 18+, and Edge or Chrome.

```bash
git clone https://github.com/vijay1667/drift-uia-mcp
cd drift-uia-mcp
npm install
npm run build      # uses the C# compiler that ships with Windows
```

Add it to your MCP client. In Antigravity: C:\Users\<user>\.gemini\config OR config according to your LLM.

```json
{
  "mcpServers": {
    "drift-uia": {
      "command": "node",
      "args": ["C:\\path\\to\\drift-uia-mcp\\index.js"],
      "env": {
        "CONFIRM": "risky",
        "ALLOWED_DOMAINS": ""
      }
    }
  }
}
```

Restart the app. The first run opens a separate browser profile. Then try:

> Open wikipedia.org, search for "screen reader" and tell me the first paragraph.

## How it works

```
AI app → Node server → uia-helper.exe → Windows UI Automation → your browser
```

| Tool | What it does |
|---|---|
| `browser_open` | Go to a URL, back, forward or reload |
| `browser_look` | List what is on screen |
| `browser_find` | Search the page; can scroll until it finds something |
| `browser_read` | Read the text |
| `browser_act` | Click, type, select, drag, scroll, upload and more, up to 30 steps at once |
| `browser_screenshot` | Picture of the page (last resort) |
| `browser_tabs` | List, open, switch and close tabs |

## Safety

- Uses its own browser profile unless you say otherwise.
- No network port. The Windows helper only talks to the Node server.
- No Alt or Windows key shortcuts, DevTools, save, open, print or clipboard.
- Blocks `file://`, `edge://` and local network addresses.
- You can limit it to chosen websites.
- Uploads only from one folder that you choose.
- Saved secrets are typed only on the website you tie them to.
- **Stop button:** move the mouse to the top-left corner of your main screen.

## What gets masked

- Password field contents.
- Card numbers, IBANs and labelled account numbers: only the last 4 digits show.
- US Social Security numbers, common API key formats and one-time codes.
- Money amounts on bank and payroll pages, and next to words like "balance".
- The same spots are painted black in screenshots.

Masking works by matching patterns. It will miss things, including text inside images. Do not treat it as a guarantee.

## Settings

Set these as `env` in your MCP config.

| Name | Meaning |
|---|---|
| `BROWSER` | `edge` (default) or `chrome` |
| `BROWSER_ATTACH` | `mine` uses your everyday window. The AI can then reach all your logins |
| `ALLOWED_DOMAINS` | Only act on these sites, e.g. `github.com,wikipedia.org` |
| `BLOCKED_DOMAINS` | Never act on these sites |
| `CONFIRM` | `risky` (default), `all` or `off` |
| `UPLOAD_DIR` | Folder uploads may come from. Uploads are off without it |
| `MASK_MONEY_DOMAINS` | Treat these sites as money pages |
| `KEEP_MONEY_DOMAINS` | Do not mask amounts on these sites |
| `MASK` | `off` turns off pattern masking |
| `BROWSER_SECRET_X`, `BROWSER_SECRET_DOMAIN_X` | A secret typed as `${{secrets.X}}`, and its website |
| `ENABLE_MACROS` | `true` adds saved, replayable steps |
| `ALLOW_PRIVATE_IPS` | `true` allows localhost and intranet pages |
| `TYPE_DELAY_MS` | Raise it if a text box drops characters |

## Limits

- Windows only.
- It takes over your mouse and keyboard, and the browser must stay on screen.
- Button checks and money masking expect English.
- No network status codes, JavaScript errors or raw HTML.
- Websites can still detect automation from behaviour. It does not solve CAPTCHAs.
- A web page can try to trick the AI with hidden instructions. The guards lower that risk but cannot remove it.

## Troubleshooting

- **Server not showing in Claude Desktop?** Some Windows installs read the config from `%LOCALAPPDATA%\Packages\Claude_pzs8sxrjxfjjc\LocalCache\Roaming\Claude`.
- **`node` not found?** Use `C:\\Program Files\\nodejs\\node.exe` as the command.
- By default, you should have the csc.exe at `C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319` which is the C# Compiler. If it's missing download it from [here](https://learn.microsoft.com/en-us/dotnet/framework/install/guide-for-developers)
- **Build fails after an update?** Close the AI app first, so the helper is not running.

## Contributing

Issues and pull requests are welcome. Include the website, what you asked for and the error text. Remove passwords and account details first.

## License

MIT
