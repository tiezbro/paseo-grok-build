import { writeFile } from "node:fs/promises";
import { test, expect } from "@playwright/test";
import { speedFixture } from "./speed-fixture.mjs";

test("the Fast control changes the next native turn for only its own session", async ({
  page,
}, testInfo) => {
  test.setTimeout(150000);
  await speedFixture(async ({ origin, rows, session }) => {
    await session("Speed A", "grok-4.7", "SPEEDTEST_A0");
    await session("Speed B", "grok-4.6", "SPEEDTEST_B0");
    const row = (tag) => rows.find((r) => r.tag === tag);
    expect(row("SPEEDTEST_A0").tier).toBeUndefined();
    expect(row("SPEEDTEST_B0").tier).toBeUndefined();
    expect(row("SPEEDTEST_A0").session).not.toBe(row("SPEEDTEST_B0").session);
    const open = async (title) => {
      await page.goto(origin);
      await page
        .getByRole("button", { name: new RegExp(title) })
        .filter({ visible: true })
        .first()
        .click({ timeout: 20000 });
      await expect(
        page
          .getByTestId("agent-feature-fast")
          .filter({ visible: true })
          .first(),
      ).toBeVisible({ timeout: 20000 });
    };
    const send = async (tag) => {
      const input = page
        .getByRole("textbox", { name: "Message agent..." })
        .filter({ visible: true })
        .first();
      await input.fill(tag);
      await input.press("Enter");
      await expect(
        page
          .getByText("ACK_" + tag, { exact: true })
          .filter({ visible: true })
          .first(),
      ).toBeVisible({ timeout: 20000 });
      return row(tag);
    };
    await open("Speed A");
    const fast = page.getByTestId("agent-feature-fast").filter({ visible: true }).first();
    const bolt = fast.locator("svg");
    await fast.screenshot({ path: testInfo.outputPath("fast-off.png") });
    await expect(bolt).toHaveClass(/\blucide-zap\b/);
    const thinking = page
      .getByRole("button", { name: /Select thinking option/i })
      .filter({ visible: true });
    await thinking.click();
    await page
      .getByRole("button", { name: "Extra high", exact: true })
      .filter({ visible: true })
      .first()
      .click();
    await fast.click();
    expect(await send("SPEEDTEST_A1")).toMatchObject({
      model: "grok-4.7",
      effort: "xhigh",
      tier: "priority",
      session: row("SPEEDTEST_A0").session,
    });
    await expect(bolt).toHaveClass(/\blucide-zap\b/);
    await fast.screenshot({ path: testInfo.outputPath("fast-on.png") });
    await page.screenshot({ path: testInfo.outputPath("session-fast.png") });
    await open("Speed B");
    expect((await send("SPEEDTEST_B1")).tier).toBeUndefined();
    await open("Speed A");
    await page
      .getByTestId("combined-model-selector")
      .filter({ visible: true })
      .click();
    await page
      .getByText("composer-2.5", { exact: true })
      .filter({ visible: true })
      .first()
      .click();
    await expect(thinking).toHaveCount(0);
    const composer = await send("SPEEDTEST_COMPOSER");
    expect(composer).toMatchObject({
      model: "composer-2.5",
      tier: "priority",
      session: row("SPEEDTEST_A0").session,
    });
    expect(composer.effort).toBeUndefined();
    await fast.click();
    expect((await send("SPEEDTEST_A2")).tier).toBeUndefined();
    await writeFile(
      testInfo.outputPath("receiver.json"),
      JSON.stringify(rows, null, 2),
    );
  });
});
