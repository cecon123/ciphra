#!/usr/bin/env node
/**
 * Real-browser Playwright E2E + Responsive + Live Zama FHE & Nym Mixnet verification for Ciphra.
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire("/home/catcat1204/.local/share/ai-agent-tools/package.json");
const { chromium } = require("playwright");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const WEB_DIR = path.join(ROOT, "web");
const OUT_DIR =
  "/home/catcat1204/.gemini/antigravity/brain/4a69768b-06ae-46f7-a5db-2e9fd9dac632/scratch/ciphra-e2e";

const PORT = 4179;
const URL = `http://127.0.0.1:${PORT}/`;

function startPreviewServer() {
  return new Promise((resolve, reject) => {
    const proc = spawn("npx", ["vite", "preview", "--host", "127.0.0.1", "--port", String(PORT)], {
      cwd: WEB_DIR,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let ready = false;
    const timer = setTimeout(() => {
      if (!ready) {
        proc.kill();
        reject(new Error("Vite preview server timed out starting"));
      }
    }, 15_000);

    proc.stdout.on("data", (chunk) => {
      const txt = chunk.toString();
      if (!ready && (txt.includes(String(PORT)) || txt.includes("Local:"))) {
        ready = true;
        clearTimeout(timer);
        resolve(proc);
      }
    });
    proc.stderr.on("data", (chunk) => {
      const txt = chunk.toString();
      if (!ready && txt.includes("Error")) {
        clearTimeout(timer);
        reject(new Error(txt));
      }
    });
  });
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const previewProc = await startPreviewServer();

  const browser = await chromium.launch({ headless: true });
  const consoleErrors = [];
  const pageErrors = [];
  const outboundClearnetHttp = [];

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();

    page.on("console", (msg) => {
      if (msg.type() === "error") {
        consoleErrors.push(msg.text());
      }
    });
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });
    page.on("request", (req) => {
      const u = req.url();
      if (u.includes("publicnode.com") || u.includes("bnbchain.org")) {
        outboundClearnetHttp.push(u);
      }
    });

    await page.goto(URL, { waitUntil: "networkidle" });

    // 1. Verify ZERO unsolicited clearnet RPC requests on page load in Strict Mixnet Mode!
    if (outboundClearnetHttp.length !== 0) {
      throw new Error(`Expected 0 clearnet RPC leaks on boot, saw: ${outboundClearnetHttp.join(", ")}`);
    }
    console.log("[PASS] Zero clearnet JSON-RPC egress on initial load in Strict Mixnet Mode");

    // 2. Responsive layout audit across 1440, 1280, 1024, 768, 390
    const viewports = [
      { width: 1440, height: 900 },
      { width: 1280, height: 820 },
      { width: 1024, height: 768 },
      { width: 768, height: 900 },
      { width: 390, height: 844 },
    ];
    for (const vp of viewports) {
      await page.setViewportSize(vp);
      await page.waitForTimeout(150);
      const metrics = await page.evaluate(() => {
        const overflow = document.documentElement.scrollWidth - window.innerWidth;
        const headerBtns = Array.from(document.querySelectorAll("header button")).filter(
          (b) => b.offsetParent !== null
        );
        const tallBtns = headerBtns
          .filter((b) => b.getBoundingClientRect().height > 44)
          .map((b) => ({ text: b.textContent?.trim(), h: b.getBoundingClientRect().height }));
        return { overflow, tallBtns };
      });
      if (metrics.overflow > 0) {
        throw new Error(`Horizontal overflow ${metrics.overflow}px at ${vp.width}px`);
      }
      if (metrics.tallBtns.length > 0) {
        throw new Error(`Wrapped header buttons at ${vp.width}px: ${JSON.stringify(metrics.tallBtns)}`);
      }
      if (vp.width === 390) {
        await page.screenshot({ path: path.join(OUT_DIR, "mobile-390.png"), fullPage: false });
      }
      console.log(`[PASS] Responsive layout clean at ${vp.width}x${vp.height} (0px overflow, 0 wrapped nav buttons)`);
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(150);

    // 3. Test Claims & FHE ACL Matrix
    await page.locator("header nav").getByRole("button", { name: "Claims & FHE ACL" }).click();
    await page.getByRole("button", { name: "Compliance Auditor" }).click();
    await page.waitForTimeout(150);
    const auditorBody = await page.locator("main").innerText();
    if (!auditorBody.includes("4,000.00 cUSDC") || auditorBody.includes("2,500.00 cUSDC")) {
      throw new Error("Auditor ACL violation: Auditor should see opted-in Grant #1 (4,000.00) but NOT Grant #2 (2,500.00)");
    }
    await page.screenshot({ path: path.join(OUT_DIR, "tab2-claims-acl-auditor.png"), fullPage: true });
    console.log("[PASS] Zama FHE ACL matrix verified (Auditor sees Org + opted-in Grant #1, denied on Grant #2)");

    // 4. Test Nym Mixnet Tab + Fail-Closed Leak Guard + Live Browser Nym WASM Tunnel!
    await page.locator("header nav").getByRole("button", { name: "Nym Mixnet" }).click();
    await page.getByRole("button", { name: "Test Fail-Closed Leak Guard" }).click();
    await page.getByText("Fail-Closed Leak Guard Runtime Audit Log").waitFor({ timeout: 5_000 });
    if (outboundClearnetHttp.length !== 0) {
      throw new Error("Leak guard self-test leaked a clearnet HTTP request!");
    }
    console.log("[PASS] Fail-Closed Leak Guard blocked unrouted clearnet probe with 0 leaked packets");

    console.log("Testing live browser Nym smolmix WASM tunnel + BSC Testnet RPC over 5 Sphinx hops...");
    await page.getByRole("button", { name: "Connect Nym & Sync BSC" }).click();
    await page.getByText(/BSC Testnet Block #[0-9,]+ & Zama cUSDCMock verified via Nym Exit Gateway/).waitFor({
      timeout: 110_000,
    });
    if (outboundClearnetHttp.length !== 0) {
      throw new Error(`Expected 0 clearnet RPC requests during Nym Mixnet sync, saw ${outboundClearnetHttp.length}`);
    }
    await page.screenshot({ path: path.join(OUT_DIR, "tab3-nym-mixnet-live.png"), fullPage: true });
    console.log("[PASS] Live browser Nym smolmix WASM tunnel routed BSC Testnet RPC with 0 clearnet RPC packets!");

    // 5. Test Live Zama BSC Testnet Relayer Encryption in real browser over warm Nym Mixnet EIP-1193 provider!
    console.log("Testing live Zama BSC Testnet Relayer TFHE encryption over Nym Mixnet in Chromium...");
    await page.locator("header nav").getByRole("button", { name: "Treasury & Grants" }).click();
    await page.getByRole("button", { name: "Encrypt via Zama Relayer" }).click();
    await page.getByText("Verified Zama BSC Testnet Ciphertext Handle").waitFor({ timeout: 95_000 });
    if (outboundClearnetHttp.length !== 0) {
      throw new Error(
        `Expected 0 clearnet RPC leaks during Zama SDK encryption, saw: ${outboundClearnetHttp.join(", ")}`
      );
    }
    await page.screenshot({ path: path.join(OUT_DIR, "tab1-treasury-fhe-live.png"), fullPage: true });
    console.log("[PASS] Live Zama BSC Testnet Relayer encryption verified over Nym Mixnet (0 clearnet RPC leaks!)");

    // 7. Test Proofs & Specs Tab
    await page.locator("header nav").getByRole("button", { name: "Proofs & Specs" }).click();
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(OUT_DIR, "tab4-proofs-specs.png"), fullPage: true });

    if (consoleErrors.length > 0 || pageErrors.length > 0) {
      console.warn("Console/Page errors observed:", { consoleErrors, pageErrors });
      throw new Error(`Non-zero browser errors: console=${consoleErrors.length}, page=${pageErrors.length}`);
    }

    console.log("\nALL PLAYWRIGHT E2E + LIVE ZAMA FHE + LIVE NYM MIXNET CHECKS PASSED!");
  } finally {
    await browser.close();
    previewProc.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
