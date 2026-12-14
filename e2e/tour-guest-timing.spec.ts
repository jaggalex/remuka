import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

test.use({ locale: "ru-RU", viewport: { width: 1440, height: 900 } });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const fill = (page: Page, name: string, text: string) => page.getByLabel(name, { exact: true }).fill(text);

// Keep this path completely in the UI, including signup, placement and the guest hand-off.
test("a newly placed note can be revealed, reviewed, questioned and copied at the same moment", async ({
  page,
  browser,
}) => {
  const click = (name: string) => button(page, name).first().click();
  await page.route("**/api/config", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), stickerVisuals: true } });
  });
  await page.goto("/");
  await click("Войти");
  await page.getByRole("link", { name: "Своя комната — за минуту" }).click();
  await fill(page, "Как к вам обращаться", "Мария");
  await fill(page, "Почта", randomUUID() + "@example.test");
  await fill(page, "Пароль", "Test-room-354!");
  await click("Создать аккаунт");
  await page.getByRole("link", { name: "заходите" }).click();
  await click("Новая комната");
  await page.getByRole("textbox").last().fill("Возврат");
  await click("Создать комнату");
  await click("Фрейм");
  await page.mouse.click(720, 420);
  await expect(button(page, "Переименовать раздел")).toBeVisible();
  await click("Вписать");
  for (const [x, label] of [
    [450, "Заявка"],
    [990, "Проверка"],
  ] as const) {
    await page.mouse.dblclick(x, 420);
    await expect(page.getByRole("button", { name: /Курсив/ }).first()).toBeVisible();
    await page.keyboard.insertText(label);
    await page.mouse.click(1380, 750);
  }
  await page.mouse.click(450, 420);
  await click("Иллюстрация");
  await click("Запуск");
  await page.mouse.click(1380, 750);
  await click("Колода");
  await click("Экскурсии");
  await click("Из презентации");
  await fill(page, "Название экскурсии", "Как вернуть покупку");
  await click("Записать показ");
  await page.getByRole("combobox", { name: "Эффект" }).selectOption("reveal");
  await page.mouse.click(485, 380);
  await expect(page.getByText(/Акценты 1\/40/)).toBeVisible();
  // Record enough real dwell time for each clip, independent of hardware speed.
  await page.waitForTimeout(1400);
  await page.mouse.click(935, 380);
  await expect(page.getByText(/Акценты 2\/40/)).toBeVisible();
  await page.waitForTimeout(1400);
  await click("Завершить");
  await click("Принять дубль");
  await click("Акценты и титры");
  await page.getByRole("button", { name: /^Проверка ·/ }).click();
  await click("Титр к акценту");
  await fill(page, "Текст титра", "Передайте квитанцию");
  await click("Готово");
  await click("Сохранить экскурсию");
  await click("Поделиться «Как вернуть покупку»");
  await click("Разрешить публикации");
  await page.getByRole("alertdialog").getByRole("button", { name: "Разрешить публикации" }).click();
  await click("Проверить состав");
  await expect(page.getByRole("alert")).toContainText("Включите содержимое");
  for (const label of ["Включить содержимое фреймов из шагов", "Разрешить создать копию", "Разрешить вопросы"])
    await page.getByText(label, { exact: true }).click();
  await click("Проверить состав");
  await expect(page.locator(".tour-publish .visual-sample")).toHaveCount(1);
  await expect(page.getByText("Передайте квитанцию", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /· Титры$/ }).click();
  const position = (p: Page) => p.getByRole("slider", { name: "Позиция показа" });
  const start = await position(page).inputValue();
  await click("Закрыть экскурсию");
  await page.getByText("Я проверил состав и текст экскурсии", { exact: true }).click();
  await click("Создать ссылку");
  const url = await page.getByLabel("Гостевая ссылка", { exact: true }).inputValue();
  const guest = await browser.newPage({ locale: "ru-RU", viewport: { width: 390, height: 844 }, hasTouch: true });
  try {
    const tap = (name: string) => button(guest, name).tap();
    await guest.goto(url);
    await tap("Начать экскурсию");
    await tap("Пауза");
    await tap("Следующий фрагмент");
    await expect(position(guest)).toHaveValue(start);
    await expect(guest.getByText("Передайте квитанцию", { exact: true }).last()).toBeVisible();
    await guest.screenshot({ path: test.info().outputPath("guest-moment.png") });
    await tap("Задать вопрос");
    await fill(guest, "Вопрос", "Что приложить?");
    await tap("Отправить вопрос");
    await expect(guest.getByText("Ждёт ответа")).toBeVisible();
    await tap("Вернуться к экскурсии");
    await expect(position(guest)).toHaveValue(start);
    await tap("Продолжить");
    await expect(button(guest, "Ещё раз")).toBeVisible();
    await tap("Задать вопрос");
    await tap("Вернуться к экскурсии");
    await expect(button(guest, "Ещё раз")).toBeVisible();
    await click("К экскурсиям");
    await click("Вопросы гостей");
    await click("Что приложить?");
    await click("Открыть исходный шаг");
    await expect(position(page)).toHaveValue(start);
    await expect(button(page, "Продолжить")).toBeVisible();
    const copy = await page.context().newPage();
    await copy.goto(url);
    for (const name of ["Начать экскурсию", "Пауза", "Следующий фрагмент", "Создать копию", "Создать комнату"])
      await button(copy, name).click();
    await expect(position(copy)).toHaveValue(start);
    await expect(button(copy, "Продолжить")).toBeVisible();
    await copy.screenshot({ path: test.info().outputPath("copied-moment.png") });
  } finally {
    await guest.close();
  }
});
