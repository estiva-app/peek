# Peek

Peek is Estiva's team-communication app: DMs, Topics, Huddles, the
Screener and the Desk. It runs at https://peek.estiva.app.

Its screens are built from the shared package `@estiva-app/ui`. Its
messages, and everything else it keeps, live on the Estiva relay.

## Run it

```bash
npm ci
npm run dev          # the app on http://localhost:5173
npm run storybook    # the parts on http://localhost:6006
```

## Check it

```bash
npx tsc -b           # typecheck, the same as the build
npm run test:run     # the tests
npm run lint:rules   # the gate lint
npm run lint:tokens  # the token lint
```

A push to `main` deploys: `.github/workflows/deploy.yml`.

## For Claude sessions

`CLAUDE.md` is the index of the rules.

## License

[Apache-2.0](LICENSE). Copyright 2026 Estiva.

Third-party names, logos, icons and portraits used in demo and prototype
assets (`demo-scenarios/`, `src/assets/`) are not covered by it and keep their
owners' terms. The Material Symbols icons are Google's, under Apache-2.0.
