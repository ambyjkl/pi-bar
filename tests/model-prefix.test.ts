import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { initTheme, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { FooterSegment } from "../extensions/status-footer.ts";

const directory = mkdtempSync(join(tmpdir(), "pi-bar-model-prefix-test-"));
const previousConfig = process.env.PI_BAR_CONFIG;
process.env.PI_BAR_CONFIG = join(directory, "config.json");
const { default: statusFooter, layoutFooter, stripModelVendorPrefix } = await import("../extensions/status-footer.ts");
initTheme("dark", false);

after(() => {
	if (previousConfig === undefined) delete process.env.PI_BAR_CONFIG;
	else process.env.PI_BAR_CONFIG = previousConfig;
	rmSync(directory, { recursive: true, force: true });
});

test("vendor prefix is removed only when a model name remains after it", () => {
	assert.equal(stripModelVendorPrefix("claude-opus-4.7"), "opus-4.7");
	assert.equal(stripModelVendorPrefix("gpt-5.1-codex"), "5.1-codex");
	assert.equal(stripModelVendorPrefix("GPT-4o"), "4o", "case-insensitive");
	assert.equal(stripModelVendorPrefix("gemini-2.5-pro"), "gemini-2.5-pro", "other vendors are kept");
	assert.equal(stripModelVendorPrefix("claude-"), "claude-", "nothing left to show");
	assert.equal(stripModelVendorPrefix("claude"), "claude");
	assert.equal(stripModelVendorPrefix("my-claude-model"), "my-claude-model", "only a leading prefix");
});

// Renders the real footer at a given width, using the default segments.
async function footerLines(model: { provider: string; id: string }, widths: number[]) {
	const handlers = new Map<string, (event: never, ctx: ExtensionContext) => unknown>();
	let footer: { render(width: number): string[]; dispose?(): void } | undefined;
	const theme = { fg: (_color: string, text: string) => text, bold: (text: string) => text };
	const ctx = {
		cwd: directory, mode: "tui", hasUI: true, model,
		getContextUsage: () => ({ percent: 12.3, contextWindow: 1_000_000 }),
		sessionManager: { getSessionId: () => "s", getLeafId: () => null, getEntries: () => [], getBranch: () => [] },
		modelRegistry: { getAvailable: () => [] },
		ui: {
			notify() {},
			setFooter: (factory: Function | undefined) => {
				footer?.dispose?.();
				footer = factory?.({ requestRender() {} }, theme, { getExtensionStatuses: () => new Map() });
			},
			custom() {},
		},
	} as unknown as ExtensionContext;
	statusFooter({
		on: (name: string, handler: (event: never, ctx: ExtensionContext) => unknown) => handlers.set(name, handler),
		registerCommand() {},
		getThinkingLevel: () => "medium",
	} as unknown as ExtensionAPI);
	await handlers.get("session_start")?.({} as never, ctx);
	return widths.map((width) => stripVTControlCharacters(footer!.render(width)[0]));
}

test("footer drops claude- and gpt- before shortening other values, and restores on resize", async () => {
	const [wide, tight, narrow, back] = await footerLines({ provider: "anthropic", id: "claude-opus-4-7-20250101" }, [120, 40, 30, 120]);
	assert.equal(wide, "claude-opus-4-7  ❯  medium  ❯  12.3% / 1.0M");
	assert.equal(tight, "opus-4-7  ❯  medium  ❯  12.3% / 1.0M", "the first compression hides the prefix; spacing stays roomy");
	assert.equal(narrow, "opus-4-7 ❯ medium ❯ 12.3%");
	assert.equal(back, wide);

	const [gpt] = await footerLines({ provider: "openai", id: "gpt-5.1-codex" }, [24]);
	assert.equal(gpt, "5.1-codex ❯ med ❯ 12.3%");
});

test("footer never exceeds the requested width while the prefix is hidden", async () => {
	const widths = Array.from({ length: 60 }, (_, index) => index + 10);
	const lines = await footerLines({ provider: "anthropic", id: "claude-opus-4-7" }, widths);
	lines.forEach((line, index) => assert.ok(visibleWidth(line) <= widths[index], `${widths[index]}: ${line}`));
});

test("the model prefix shows only on an uncompressed footer, at every width", () => {
	const input: FooterSegment[] = [
		{ name: "model", text: "claude-opus-4-7", alternatives: ["opus-4-7"] },
		{ name: "thinking", text: "medium", alternatives: ["med"] },
		{ name: "context", text: "12.3% / 1.0M", alternatives: ["12.3%"] },
		{ name: "progress", text: "Reviewing the diff in extensions/status-footer.ts and the tests" },
	];
	const badges = ["Ready"];
	const full = layoutFooter(input, badges, 10_000);
	assert.ok(full.includes("claude-"));
	for (let width = 1; width <= visibleWidth(full) + 8; width++) {
		const rendered = layoutFooter(input, badges, width);
		assert.ok(visibleWidth(rendered) <= width, `${width}: ${rendered}`);
		if (width < visibleWidth(full)) assert.ok(!rendered.includes("claude-"), `${width}: ${rendered}`);
		if (rendered.includes("claude-")) assert.equal(rendered, full, `${width}: ${rendered}`);
	}
});
