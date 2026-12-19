#!/usr/bin/env node
/**
 * Renders Ciphra's 512x512 square institutional emblem (`docs/ciphra-logo.png`) via Playwright @2x.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire("/home/catcat1204/.local/share/ai-agent-tools/package.json");
const { chromium } = require("playwright");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const html = `<!doctype html>
<html>
<head>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    width: 512px;
    height: 512px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: #14171A;
  }
</style>
</head>
<body>
  <svg width="512" height="512" viewBox="0 0 512 512" fill="none" xmlns="http://www.w3.org/2000/svg">
    <rect width="512" height="512" rx="96" fill="#14171A"/>
    <rect x="28" y="28" width="456" height="456" rx="76" stroke="#2B3138" stroke-width="4"/>
    <!-- Outer architectural octagon / mixnet ring -->
    <circle cx="256" cy="256" r="176" stroke="#D69E2E" stroke-opacity="0.24" stroke-width="3" stroke-dasharray="10 10"/>
    <!-- Primary FHE vault shield -->
    <path
      d="M256 96L388 166V296C388 358 331 406 256 428C181 406 124 358 124 296V166L256 96Z"
      fill="#1C2127"
      stroke="#D69E2E"
      stroke-width="18"
      stroke-linejoin="round"
    />
    <!-- Inner Sphinx hop lattice arcs -->
    <path
      d="M256 144L344 191V286C344 330 305 365 256 382C207 365 168 330 168 286V191L256 144Z"
      stroke="#F8F6F1"
      stroke-opacity="0.22"
      stroke-width="5"
      stroke-linejoin="round"
    />
    <!-- Keyhole / homomorphic cipher core -->
    <circle cx="256" cy="244" r="38" fill="#F8F6F1"/>
    <circle cx="256" cy="244" r="16" fill="#14171A"/>
    <path d="M256 282V334" stroke="#D69E2E" stroke-width="22" stroke-linecap="round"/>
    <!-- 3 Sphinx mixnet nodes on perimeter -->
    <circle cx="256" cy="96" r="11" fill="#F8F6F1" stroke="#D69E2E" stroke-width="5"/>
    <circle cx="388" cy="166" r="11" fill="#157347" stroke="#F8F6F1" stroke-width="4"/>
    <circle cx="124" cy="166" r="11" fill="#157347" stroke="#F8F6F1" stroke-width="4"/>
  </svg>
</body>
</html>`;

async function main() {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 512, height: 512 },
      deviceScaleFactor: 1,
    });
    await page.setContent(html);
    const outPath = path.join(ROOT, "docs/ciphra-logo.png");
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    await page.screenshot({ path: outPath, omitBackground: false });
    const pubPath = path.join(ROOT, "web/public/ciphra-logo.png");
    fs.mkdirSync(path.dirname(pubPath), { recursive: true });
    fs.copyFileSync(outPath, pubPath);
    console.log(`Rendered ${outPath} (512x512)`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
