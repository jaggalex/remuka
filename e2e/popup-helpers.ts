import { expect, type Page } from "@playwright/test";
import { openBoard, register, seedStableNote } from "./helpers";

export interface Probe {
  camera: { x: number; y: number; zoom: number };
  widgets: { id: string; x: number; y: number; width: number; height: number }[];
  selectedIds: string[];
}

export const probe = (page: Page) =>
  page.evaluate(() => {
    const { camera, selectedIds } = (window as unknown as { __remo: Probe }).__remo;
    return { camera: { ...camera }, selectedIds: [...selectedIds] };
  });

export async function centreOf(page: Page, id: string): Promise<{ x: number; y: number }> {
  return page.evaluate((wanted) => {
    const { camera, widgets } = (window as unknown as { __remo: Probe }).__remo;
    const widget = widgets.find((entry) => entry.id === wanted)!;
    const rect = document.querySelector(".layer.overlay")!.getBoundingClientRect();
    return {
      x: rect.left + rect.width / 2 + (widget.x + widget.width / 2 - camera.x) * camera.zoom,
      y: rect.top + rect.height / 2 + (widget.y + widget.height / 2 - camera.y) * camera.zoom,
    };
  }, id);
}

/** Rows of every open menu whose centre is off the screen or belongs to something else. */
export async function unreachableRows(page: Page, menus = ".context-menu, .rm-menu"): Promise<string[]> {
  return page.evaluate((selector) => {
    const bad: string[] = [];
    for (const menu of document.querySelectorAll<HTMLElement>(selector)) {
      for (const row of menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')) {
        const box = row.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        if (!hit || !row.contains(hit)) bad.push(`${menu.getAttribute("aria-label")} › ${row.textContent}`);
      }
    }
    return bad;
  }, menus);
}

export async function boardWithNote(page: Page, tag: string): Promise<string> {
  const account = await register(page, tag);
  await openBoard(page, account.slug, { lang: "ru" });
  const id = `${tag}-note`;
  await seedStableNote(page, { id, x: 0, y: 0, text: "Повестка" });
  await expect(page.locator(".save-state")).toHaveAttribute("data-state", "saved", { timeout: 20_000 });
  return id;
}
