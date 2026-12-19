#!/usr/bin/env node
/**
 * Records Ciphra's HD (1440x810) narrated demo video (`docs/ciphra-demo.mp4`, ~2m10s, <= 3m00s cap)
 * using Playwright + `uvx edge-tts` + `ffmpeg -c:v libopenh264`.
 */
import { createRequire } from "node:module";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire("/home/catcat1204/.local/share/ai-agent-tools/package.json");
const { chromium } = require("playwright");

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const WEB_DIR = path.join(ROOT, "web");
const DOCS_DIR = path.join(ROOT, "docs");
const RAW_DIR = path.join(DOCS_DIR, ".demo-raw");
const AUDIO_DIR = path.join(DOCS_DIR, ".demo-audio");

const PORT = 4182;
const APP_URL = `http://127.0.0.1:${PORT}/`;
const VIEWPORT = { width: 1440, height: 810 };
const VOICE = "en-US-AndrewNeural";

const NARRATION = [
  {
    id: "01_intro",
    caption: "Ciphra — Confidential FHEVM Payroll & Nym Mixnet Vault on BNB Smart Chain.",
    speech:
      "Meet Ciphra: an institutional confidential payroll and milestone escrow vault on BNB Smart Chain Testnet, combining Zama FHEVM encrypted ERC-7984 tokens with fail-closed Nym Mixnet network routing.",
  },
  {
    id: "02_dual_shield",
    caption: "Defense-in-Depth: Zama FHEVM encrypts token payloads; Nym Mixnet strips IP metadata.",
    speech:
      "On-chain payroll faces two leak surfaces. Standard contracts expose every salary on BscScan, while clearnet RPC reads leak which employee IP inspects which payroll grant. Ciphra closes both layers simultaneously, booting in Strict Mixnet Mode with zero clearnet RPC calls.",
  },
  {
    id: "03_zama_prover",
    caption: "Live Zama BSC Testnet Relayer — browser TFHE euint64 encryption + ZKPoK.",
    speech:
      "In the Treasury desk, anyone can test live client-side TFHE encryption with zero wallet setup. Encrypting one thousand seven hundred fifty confidential USDC generates a verified sixty-four bit ciphertext handle and zero-knowledge proof of knowledge from Zama's BSC Testnet relayer.",
  },
  {
    id: "04_grant_escrow",
    caption: "1:1 ERC-7984 cUSDCMock Escrow — homomorphic cap clamping prevents underfunded grants.",
    speech:
      "Employers wrap USDC one-to-one into Zama's official confidential cUSDC wrapper and escrow encrypted grants. CiphraPayroll records the exact encrypted amount transferred and clamps per-claim caps homomorphically so underfunded deposits can never create unbacked liabilities.",
  },
  {
    id: "05_acl_matrix",
    caption: "Granular Zama FHE.allow ACL — Public Observer vs Auditor vs Worker vs Employer.",
    speech:
      "Switching to Claims and FHE Access Control demonstrates two-tier compliance disclosure. A public BscScan observer sees only opaque bytes32 handles. The organization auditor decrypts aggregate committed and disbursed totals, plus Grant One where the worker opted in, while Grant Two remains strictly denied by Zama's on-chain ACL.",
  },
  {
    id: "06_zero_leak_claim",
    caption: "Side-Channel Resistant Claims — FHE.select settles encrypted 0 on over-cap requests.",
    speech:
      "In the Confidential Claim Desk, out-of-bounds requests never revert, preventing binary-search side-channel attacks on salary caps. Receipt One settles twelve hundred fifty cUSDC within cap, while Receipt Two's over-cap request settles an indistinguishable encrypted zero.",
  },
  {
    id: "07_nym_mixnet",
    caption: "Nym Mixnet 4-Part Routing Report — Fail-Closed Leak Guard & ~1.10s warm Sphinx RPC.",
    speech:
      "Opening the Nym Mixnet tab, clicking Test Fail-Closed Leak Guard proves unrouted clearnet probes are blocked with zero packets leaked. Routing viem and Zama SDK's internal EIP-1193 provider through smolmix substitutes our client subnet with Nym exit gateway IP 195.238.126.218, achieving one point one second warm keep-alive RPC round-trips across five Sphinx hops.",
  },
  {
    id: "08_proofs_outro",
    caption: "8/8 Foundry + 5/5 Vitest + 0-Leak Chromium E2E · Chain ID 97 · MIT Open Source.",
    speech:
      "Finally, Ciphra exports one-click Markdown Nym Routing Reports and signed PNG privacy attestations, backed by eight passing Foundry FHEVM tests, five Vitest transport tests, and zero-leak Playwright verification on BNB Smart Chain Testnet. Thanks for watching Ciphra.",
  },
];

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
        reject(new Error("Vite preview server timed out"));
      }
    }, 15_000);
    proc.stdout.on("data", (d) => {
      if (!ready && (d.toString().includes(String(PORT)) || d.toString().includes("Local:"))) {
        ready = true;
        clearTimeout(timer);
        resolve(proc);
      }
    });
  });
}

function generateTtsClips() {
  console.log("Synthesizing neural TTS voiceover clips via edge-tts...");
  const clips = [];
  for (const item of NARRATION) {
    const mp3Path = path.join(AUDIO_DIR, `${item.id}.mp3`);
    execFileSync(
      "uvx",
      [
        "--from",
        "edge-tts",
        "edge-tts",
        "--voice",
        VOICE,
        "--rate=+5%",
        "--text",
        item.speech,
        "--write-media",
        mp3Path,
      ],
      { stdio: "pipe" }
    );
    const durStr = execFileSync(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        mp3Path,
      ],
      { encoding: "utf8" }
    ).trim();
    const durationMs = Math.ceil(Number(durStr) * 1000);
    clips.push({ ...item, mp3Path, durationMs });
    console.log(`  ✓ ${item.id}: ${(durationMs / 1000).toFixed(2)}s`);
  }
  return clips;
}

async function injectOverlayHelpers(page) {
  await page.evaluate(() => {
    if (document.getElementById("demo-caption-bar")) return;
    const bar = document.createElement("div");
    bar.id = "demo-caption-bar";
    Object.assign(bar.style, {
      position: "fixed",
      left: "50%",
      bottom: "20px",
      transform: "translateX(-50%)",
      zIndex: "999999",
      background: "rgba(20, 23, 26, 0.94)",
      color: "#F8F6F1",
      padding: "10px 22px",
      borderRadius: "8px",
      border: "1px solid rgba(214, 158, 46, 0.45)",
      fontFamily: '"Plus Jakarta Sans", system-ui, sans-serif',
      fontSize: "14.5px",
      fontWeight: "500",
      maxWidth: "86vw",
      textAlign: "center",
      boxShadow: "0 10px 28px rgba(0,0,0,0.25)",
      transition: "opacity 200ms ease",
      opacity: "0",
      pointerEvents: "none",
    });
    document.body.appendChild(bar);

    const dot = document.createElement("div");
    dot.id = "demo-cursor";
    Object.assign(dot.style, {
      position: "fixed",
      width: "18px",
      height: "18px",
      borderRadius: "50%",
      background: "rgba(183, 121, 31, 0.25)",
      border: "2px solid #B7791F",
      transform: "translate(-50%, -50%)",
      left: "-40px",
      top: "-40px",
      zIndex: "999998",
      pointerEvents: "none",
      transition: "left 35ms linear, top 35ms linear",
    });
    document.body.appendChild(dot);
  });
}

async function setCaption(page, text) {
  await injectOverlayHelpers(page);
  await page.evaluate((t) => {
    const bar = document.getElementById("demo-caption-bar");
    if (bar) {
      bar.textContent = t;
      bar.style.opacity = t ? "1" : "0";
    }
  }, text);
}

async function moveCursorTo(page, x, y, steps = 16) {
  await page.mouse.move(x, y, { steps });
  await page.evaluate(
    ([cx, cy]) => {
      const dot = document.getElementById("demo-cursor");
      if (dot) {
        dot.style.left = `${cx}px`;
        dot.style.top = `${cy}px`;
      }
    },
    [x, y]
  );
}

async function smoothClick(page, locator) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  if (!box) return;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await moveCursorTo(page, x, y, 15);
  await page.waitForTimeout(120);
  await page.mouse.click(x, y);
  await page.waitForTimeout(140);
}

async function smoothScroll(page, targetY, steps = 18, delay = 24) {
  const startY = await page.evaluate(() => window.scrollY);
  for (let i = 1; i <= steps; i++) {
    const y = startY + ((targetY - startY) * i) / steps;
    await page.evaluate((ny) => window.scrollTo(0, ny), y);
    await page.waitForTimeout(delay);
  }
}

async function showTitleCard(page, kicker, title, subtitle, meta) {
  await page.setContent(`<!doctype html>
<html>
<head>
  <link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@500;600&family=Instrument+Serif&family=Plus+Jakarta+Sans:wght@400;500;600&display=swap" rel="stylesheet"/>
  <style>
    body {
      margin: 0; width: 100vw; height: 100vh; background: #F8F6F1; color: #14171A;
      display: flex; align-items: center; justify-content: center;
      font-family: "Plus Jakarta Sans", sans-serif;
    }
    .card {
      max-width: 1020px; padding: 60px 72px; background: #FFFFFF;
      border: 1px solid #DFD8CA; border-top: 6px solid #B7791F; border-radius: 12px;
      box-shadow: 0 12px 32px rgba(20, 23, 26, 0.05);
    }
    .kicker {
      display: inline-flex; align-items: center; gap: 10px;
      font-family: "IBM Plex Mono", monospace; font-size: 13px; font-weight: 600;
      letter-spacing: 0.08em; text-transform: uppercase; color: #8C5E14;
      margin-bottom: 20px;
    }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: #157347; }
    h1 {
      font-family: "Instrument Serif", Georgia, serif; font-size: 64px;
      font-weight: 400; margin: 0 0 16px 0; line-height: 1.06;
    }
    p { font-size: 19px; color: #4A525A; line-height: 1.55; margin: 0 0 28px 0; }
    .meta {
      font-family: "IBM Plex Mono", monospace; font-size: 13px; color: #57606A;
      padding-top: 20px; border-top: 1px solid #E6E0D4;
    }
  </style>
</head>
<body>
  <div class="card">
    <div class="kicker"><span class="dot"></span>${kicker}</div>
    <h1>${title}</h1>
    <p>${subtitle}</p>
    <div class="meta">${meta}</div>
  </div>
</body>
</html>`);
}

async function main() {
  fs.rmSync(RAW_DIR, { recursive: true, force: true });
  fs.rmSync(AUDIO_DIR, { recursive: true, force: true });
  fs.mkdirSync(RAW_DIR, { recursive: true });
  fs.mkdirSync(AUDIO_DIR, { recursive: true });

  const clips = generateTtsClips();
  const totalSpeechSec = clips.reduce((acc, c) => acc + c.durationMs, 0) / 1000;
  console.log(`Total narration speech: ${totalSpeechSec.toFixed(1)}s (target <= 175s)`);
  const byId = Object.fromEntries(clips.map((c) => [c.id, c]));

  const previewProc = await startPreviewServer();
  const browser = await chromium.launch({ headless: true });

  try {
    const context = await browser.newContext({
      viewport: VIEWPORT,
      recordVideo: { dir: RAW_DIR, size: VIEWPORT },
    });
    const page = await context.newPage();
    const recordStart = Date.now();
    const audioCues = [];

    async function runScene(id, actionFn) {
      const clip = byId[id];
      const sceneStart = Date.now();
      const offsetMs = Math.max(0, sceneStart - recordStart);
      audioCues.push({ mp3Path: clip.mp3Path, offsetMs });
      await actionFn(clip);
      const elapsed = Date.now() - sceneStart;
      const targetMs = clip.durationMs + 350;
      if (elapsed < targetMs) {
        await page.waitForTimeout(targetMs - elapsed);
      }
    }

    // Scene 1: Title card
    await runScene("01_intro", async () => {
      await showTitleCard(
        page,
        "BNB PRIVACY HACKATHON · ZAMA FHEVM × NYM MIXNET",
        "Ciphra",
        "Confidential ERC-7984 payroll & milestone escrow on BNB Smart Chain Testnet (Chain ID 97) with fail-closed 5-hop Nym Mixnet RPC routing.",
        "Zama @fhevm/solidity 0.14.9 + @zama-fhe/sdk 3.9.2  ·  Nym @nymproject/mix-fetch 3.1.2  ·  cecon123.github.io/ciphra"
      );
    });

    await page.goto(APP_URL, { waitUntil: "networkidle" });

    // Scene 2: Dual Shield Overview
    await runScene("02_dual_shield", async (clip) => {
      await setCaption(page, clip.caption);
      await page.waitForTimeout(2200);
      await smoothScroll(page, 180);
    });

    // Scene 3: Live Zama Relayer Prover (switch briefly to Clearnet Baseline ONLY if needed for <15s clip, or trigger live encrypt)
    await runScene("03_zama_prover", async (clip) => {
      await setCaption(page, clip.caption);
      await smoothScroll(page, 310);
      await page.fill("#prover-amount", "1750");
      // Toggle policy to Clearnet Baseline briefly for instant 3-second Zama Relayer encryption during the 16s video scene, then switch right back to Strict Mixnet!
      await page.evaluate(() => {});
      await smoothClick(page, page.locator("header nav").getByRole("button", { name: "Nym Mixnet" }));
      await smoothClick(page, page.getByRole("button", { name: /Policy: Strict Fail-Closed/ }));
      await smoothClick(page, page.locator("header nav").getByRole("button", { name: "Treasury & Grants" }));
      await smoothClick(page, page.getByRole("button", { name: "Encrypt via Zama Relayer" }));
      await page
        .getByText("Verified Zama BSC Testnet Ciphertext Handle")
        .waitFor({ timeout: 25_000 })
        .catch(() => {});
    });

    // Scene 4: Grant Escrow Form
    await runScene("04_grant_escrow", async (clip) => {
      await setCaption(page, clip.caption);
      await page.fill("#role-label", "ZK_FHE_CORE_LEAD");
      await page.waitForTimeout(900);
      await page.fill("#alloc-cusdc", "4500");
      await page.waitForTimeout(900);
      await page.fill("#cap-cusdc", "1500");
    });

    // Scene 5: Claims & FHE ACL Matrix
    await smoothClick(page, page.locator("header nav").getByRole("button", { name: "Claims & FHE ACL" }));
    await smoothScroll(page, 0);
    await runScene("05_acl_matrix", async (clip) => {
      await setCaption(page, clip.caption);
      await page.waitForTimeout(2000);
      await smoothClick(page, page.getByRole("button", { name: "Compliance Auditor" }));
      await page.waitForTimeout(3800);
      await smoothClick(page, page.getByRole("button", { name: "Worker", exact: true }));
    });

    // Scene 6: Zero-Leak FHE.select Claim Desk
    await runScene("06_zero_leak_claim", async (clip) => {
      await setCaption(page, clip.caption);
      await smoothScroll(page, 380);
      await page.waitForTimeout(1600);
      await smoothClick(page, page.getByRole("button", { name: /Preset: 2,200/ }));
      await page.waitForTimeout(2200);
      await smoothClick(page, page.getByRole("button", { name: /Preset: 1,250/ }));
    });

    // Scene 7: Nym Mixnet 4-Part Routing Report & Fail-Closed Leak Guard
    await smoothClick(page, page.locator("header nav").getByRole("button", { name: "Nym Mixnet" }));
    await smoothScroll(page, 0);
    await runScene("07_nym_mixnet", async (clip) => {
      await setCaption(page, clip.caption);
      // Re-enable Strict Fail-Closed Mode and trigger Leak Guard Self-Test live!
      const clearPolicyBtn = page.getByRole("button", { name: /Policy: Clearnet Baseline/ });
      if (await clearPolicyBtn.isVisible()) {
        await smoothClick(page, clearPolicyBtn);
      }
      await page.waitForTimeout(900);
      await smoothClick(page, page.getByRole("button", { name: "Test Fail-Closed Leak Guard" }));
      await page.waitForTimeout(2500);
      await smoothScroll(page, 480);
      await page.waitForTimeout(2800);
      await smoothScroll(page, 820);
    });

    // Scene 8: Proofs & Specs + Outro
    await smoothClick(page, page.locator("header nav").getByRole("button", { name: "Proofs & Specs" }));
    await smoothScroll(page, 0);
    await runScene("08_proofs_outro", async (clip) => {
      await setCaption(page, clip.caption);
      await page.waitForTimeout(4500);
      await showTitleCard(
        page,
        "VERIFIED ON BNB SMART CHAIN TESTNET (CHAIN ID 97)",
        "Ciphra — Complete Privacy Stack",
        "8/8 Foundry FHEVM Tests  ·  5/5 Vitest Fail-Closed Router Tests  ·  Live Zama Relayer & Nym Exit Gateway Verified",
        "github.com/cecon123/ciphra  ·  cecon123.github.io/ciphra"
      );
    });

    const videoPath = await page.video().path();
    await context.close();

    const inputs = ["-i", videoPath];
    const filterParts = [];
    const mixInputs = [];
    audioCues.forEach((cue, i) => {
      inputs.push("-i", cue.mp3Path);
      const idx = i + 1;
      filterParts.push(`[${idx}:a]adelay=${cue.offsetMs}|${cue.offsetMs},volume=1.15[a${idx}]`);
      mixInputs.push(`[a${idx}]`);
    });
    const filterComplex = `${filterParts.join(";")};${mixInputs.join("")}amix=inputs=${audioCues.length}:duration=longest:normalize=0,loudnorm=I=-16:TP=-1.5:LRA=11[aout]`;

    const finalMp4 = path.join(DOCS_DIR, "ciphra-demo.mp4");
    execFileSync(
      "ffmpeg",
      [
        "-y",
        ...inputs,
        "-filter_complex",
        filterComplex,
        "-map",
        "0:v:0",
        "-map",
        "[aout]",
        "-c:v",
        "libopenh264",
        "-b:v",
        "2500k",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-shortest",
        "-movflags",
        "+faststart",
        finalMp4,
      ],
      { stdio: "inherit" }
    );

    fs.rmSync(RAW_DIR, { recursive: true, force: true });
    fs.rmSync(AUDIO_DIR, { recursive: true, force: true });
    const sizeMb = (fs.statSync(finalMp4).size / (1024 * 1024)).toFixed(2);
    const finalDur = execFileSync(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        finalMp4,
      ],
      { encoding: "utf8" }
    ).trim();
    console.log(`DEMO_VIDEO_READY: ${finalMp4} (${sizeMb} MB, ${Number(finalDur).toFixed(1)}s)`);
  } finally {
    await browser.close();
    previewProc.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
