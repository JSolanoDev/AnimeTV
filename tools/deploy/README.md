# ZenkaiTV Deploy

The window behind `ZenkaiTV-Deploy.exe`. How to use it: [docs/DEPLOY.md](../../docs/DEPLOY.md).

| File | Purpose |
| --- | --- |
| `launcher/Launcher.cs` | Source of the `.exe`. Finds Node.js and starts the server without a console |
| `server.mjs` | Serves the window on `127.0.0.1`, behind a token that changes on every start |
| `engine.mjs` | The release steps: Git, checks, GitHub and the live site |
| `merge.mjs` | "Unir otra versión": brings another worktree in as pending changes, without publishing |
| `notes.mjs` | What the AI reads, what it may answer, and how the news enter the app |
| `ui/` | The window |

Changes to the `.mjs` files and `ui/` apply the next time it opens. Only a change to the launcher needs a new `.exe`, built with the compiler that ships with Windows. From the project root, in PowerShell:

```powershell
& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /target:winexe /optimize /win32icon:tools\deploy\launcher\icon.ico /r:System.Windows.Forms.dll /out:ZenkaiTV-Deploy.exe tools\deploy\launcher\Launcher.cs
```

Run the tests with `npm run test:deploy`. They use temporary repositories and never contact GitHub.
