import { expect, it } from "vitest";
import { feedbackTextError } from "./feedbackText.mjs";

it.each([
  "https://example.test",
  "www.site",
  "См. пример.рф",
  "пример。рф",
  "a.xn--p1ai",
  "Как открыть [файл](/r/test)?",
  "site.\u200Bcom",
  "mailto:user@example.ru",
  "javascript:alert(1)",
  "127.0.0.1:8000",
  "user@site.org",
  "例子.中国",
  "<a href='/test'>test</a>",
  "<script>alert(1)</script>",
  "**important**",
  "\x60code\x60",
  "<input\n disabled>",
  "plan.pdf",
])("rejects rich feedback or links %s", (value) => {
  expect(feedbackTextError(value)).not.toBeNull();
});
it.each([
  "Анна Петрова",
  "Какая версия? v1.2.3",
  "Этап 2. Готово?",
  "x < 3 и y > 4",
  "🤝 Спасибо!\nГде кнопка?",
  "НДС 20.5%",
])("keeps plain text %s", (value) => {
  expect(feedbackTextError(value)).toBeNull();
});
