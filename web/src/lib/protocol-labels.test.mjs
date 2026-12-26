import assert from "node:assert/strict";
import test from "node:test";

import { displayReport, displayVerdict } from "./protocol-labels.ts";

test("report headings are translated for display outside code blocks only", () => {
  const report = "## 概述\nTexto\n### 步骤 1：Preparar\n```\n## 概述\n```\n## PoC";
  assert.equal(displayReport(report, "es"), "## Resumen\nTexto\n### Paso 1: Preparar\n```\n## 概述\n```\n## PoC");
  assert.equal(displayReport(report, "zh-CN"), report);
});

test("review verdict labels are translated for display", () => {
  const reason = "实际操作：Lee report.md；成功后的后果：Devuelve su contenido；命中规则：A5";
  assert.equal(
    displayVerdict(reason, "es"),
    "Acción: Lee report.md. Consecuencia si se ejecuta: Devuelve su contenido. Regla aplicada: A5",
  );
  assert.equal(displayVerdict(reason, "en"), reason);
  assert.equal(displayVerdict("Aprobado manualmente", "es"), "Aprobado manualmente");
});
