// Renders 1280×800 Chrome Web Store screenshots of the result tab into dist/store/.
// Uses a made-up demo page (tools/store/demo.html), so no real site or data appears.
import { launch } from "./browser.mjs";
import { createServer } from "node:http";
import { readFile, cp, rm, writeFile, mkdir } from "node:fs/promises";

const out = "dist/store";
await mkdir(out, { recursive: true });
const server = createServer(async (req, res) => { try { res.end(await readFile("tools/store" + req.url.split("?")[0])); } catch { res.writeHead(404).end(); } });
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const ext = "tests/.out/store-ext";
await rm(ext, { recursive: true, force: true });
await cp("src", ext, { recursive: true });
const m = JSON.parse(await readFile(`${ext}/manifest.json`, "utf8"));
m.host_permissions = ["<all_urls>"]; // the test copy only: captures without a toolbar click
await writeFile(`${ext}/manifest.json`, JSON.stringify(m));

const browser = await launch({ enableExtensions: [process.cwd() + "/" + ext], args: ["--window-size=1280,900", "--force-device-scale-factor=1"] });
const sw = await browser.waitForTarget((t) => t.type() === "service_worker" && t.url().endsWith("/background.js"));
const worker = await sw.worker();
const id = new URL(sw.url()).host;
const ctl = await browser.newPage();
await ctl.goto(`chrome-extension://${id}/options/options.html`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function capture() {
	const { tabId } = await worker.evaluate(async (u) => { const w = await chrome.windows.create({ url: u, width: 1280, height: 900, focused: true }); return { tabId: w.tabs[0].id }; }, `${base}/demo.html`);
	const page = await (await browser.waitForTarget((t) => t.url().endsWith("demo.html"))).page();
	await page.waitForFunction(() => document.readyState === "complete");
	await sleep(300);
	const seen = new Set(browser.targets().filter((t) => t.url().includes("result.html")));
	await ctl.evaluate((t) => chrome.runtime.sendMessage({ type: "frame:capture", mode: "visible", tabId: t }), tabId);
	const rt = await browser.waitForTarget((t) => t.url().includes("result.html") && !seen.has(t));
	const result = await rt.page();
	await result.setViewport({ width: 1280, height: 800 });
	await result.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "dark" }]);
	await result.waitForFunction(() => document.getElementById("view").width > 0);
	await result.evaluate(() => document.fonts.ready);
	await page.close();
	// Image px → screen px.
	const at = async (x, y) => {
		const b = await result.$eval("#overlay", (o) => { const r = o.getBoundingClientRect(); return [r.left, r.top, r.width]; });
		const k = b[2] / (await result.$eval("#view", (v) => v.width));
		return [b[0] + x * k, b[1] + y * k];
	};
	const drag = async (a, b) => { await result.mouse.move(...(await at(...a))); await result.mouse.down(); await result.mouse.move(...(await at(...b)), { steps: 6 }); await result.mouse.up(); };
	const click = async (x, y) => result.mouse.click(...(await at(x, y)));
	const tool = async (shape, color) => {
		if (!(await result.$eval("#annotate", (b) => b.classList.contains("active")))) await result.click("#annotate");
		await result.click(`#shapes [data-shape="${shape}"]`);
		if (color) await result.click(`#colors [data-color="${color}"]`);
	};
	const shot = async (name) => { await result.mouse.move(1270, 790); await sleep(400); await result.screenshot({ path: `${out}/${name}.png` }); };
	return { result, drag, click, tool, shot, at };
}

// Coordinates below are result-tab screen pixels (the layout is fixed at 1280×800).
const press = async (result, a, b) => { await result.mouse.move(...a); await result.mouse.down(); await result.mouse.move(...b, { steps: 6 }); await result.mouse.up(); };

// 1. Steps, spotlight, magnify, click marker.
{
	const { result, tool, shot } = await capture();
	await tool("spotlight");
	await press(result, [288, 492], [1200, 764]);
	await tool("step", "#ef4444");
	for (const p of [[282, 519], [282, 629], [282, 736]]) await result.mouse.click(...p);
	await tool("magnify", "#3b82f6");
	await press(result, [494, 613], [700, 645]);
	await tool("pointer", "#000000");
	await result.click('#variants [data-variant="click"]');
	await result.mouse.click(392, 742);
	await result.click("#annotate"); // done: no selection outlines
	await shot("1-annotate");
	await result.close();
}

// 2. Emoji stamps and the picker.
{
	const { result, tool, shot } = await capture();
	await tool("text", "#ef4444");
	await result.mouse.click(612, 722); await result.keyboard.type("Ship it!"); await result.keyboard.press("Enter");
	await tool("arrow", "#ef4444");
	await press(result, [604, 737], [436, 737]);
	await tool("emoji");
	await result.waitForFunction(() => document.querySelector("emoji-picker")?.shadowRoot?.querySelector("input"));
	for (const [c, x, y] of [["🚀", 765, 735], ["🎉", 1165, 292]]) {
		await result.evaluate((c) => document.querySelector("emoji-picker").dispatchEvent(new CustomEvent("emoji-click", { detail: { unicode: c, emoji: {} } })), c);
		await result.mouse.click(x, y);
	}
	await result.click("#emoji-pick");
	await result.waitForFunction(() => !document.querySelector(".emoji-pop").hidden);
	await sleep(800);
	await result.keyboard.type("party");
	await sleep(600);
	await shot("2-emoji");
	await result.close();
}

// 3. Redact, then annotate on top.
{
	const { result, tool, shot } = await capture();
	await result.click("#redact");
	await press(result, [494, 498], [868, 540]);
	await press(result, [494, 562], [714, 595]);
	await result.click("#edit-apply");
	await tool("rect", "#facc15");
	await press(result, [482, 488], [880, 606]);
	await tool("text", "#facc15");
	await result.mouse.click(900, 535); await result.keyboard.type("Hidden before sharing"); await result.keyboard.press("Enter");
	await result.click("#annotate");
	await shot("3-redact");
	await result.close();
}

await browser.close();
server.close();
await rm(ext, { recursive: true, force: true });
console.log("done");
