# 颜选：护肤购物 Demo

A full-stack Node.js demo for skincare product discovery, ingredient information, routines, and mock commerce.

## Run locally

Requires Node.js 22 or newer.

```bash
npm start
```

Open `http://localhost:4173`. The demo uses a small local catalog. Model and web-search API keys are optional. Orders are simulated and do not create real transactions.

## Deployment

This repository includes a Render Blueprint (`render.yaml`). Deploy it as a Render Web Service. Free instances may sleep when idle and use an ephemeral filesystem, so local SQLite records can reset after restarts or redeploys.

The SID research lab requires a separate Python/PyTorch environment and is not part of the standard Node deployment.