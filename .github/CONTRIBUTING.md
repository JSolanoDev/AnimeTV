# Contributing to ZenkaiTV

## Set up

Install Node.js 20.9 or newer, then run `npm install` and `npm run dev`. The app opens at <http://localhost:4173>.

## Before you write code

- The client is plain JavaScript with a shared global scope, on purpose. Please do not propose a framework, bundler or TypeScript migration in a feature pull request.
- For anything larger than a fix, open an issue first so we can agree on the approach.
- Only connect sources you are allowed to use.

## Rules the checks enforce

- **Versions.** If you change a site file, run `npm run version:bump` once. Browsers keep each version for a year, so a skipped bump leaves viewers with old code.
- **Android copy.** Files under `android/app/src/main/assets/` must match their originals at the root.
- **No secrets.** Keys belong in `.env.local`, which Git ignores.

Do not include changes to `package-lock.json` or `deploy-vercel.ps1`.

## Open a pull request

1. Run `npm run check`, `npm test` and `npm run build`.
2. For interface changes, check the page in a browser at desktop and phone sizes, and attach screenshots.
3. Describe what changes for the viewer and what you could not test.

Embedded players must stay in their own frame, apart from the direct video player. Keep the credits of third-party projects.
