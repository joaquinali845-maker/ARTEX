import type { AppLocale } from "@/i18n/config";

// The backend validates these headings and labels in Chinese, so stored text keeps
// them as is. Only the displayed copy is translated.
const REPORT_HEADINGS: Record<string, string> = {
  概述: "Resumen",
  影响: "Impacto",
  影响与危害: "Impacto",
  受影响范围: "Alcance afectado",
  前置条件: "Requisitos previos",
  复现步骤: "Pasos de reproducción",
  复现过程: "Proceso de reproducción",
  测试过程: "Proceso de prueba",
  证据: "Evidencia",
  最终结果: "Resultado final",
  根因分析: "Causa raíz",
  修复建议: "Recomendaciones de corrección",
};

export function displayReport(report: string, locale: AppLocale): string {
  if (locale !== "es") return report;
  let fence = "";
  return report
    .split("\n")
    .map((line) => {
      const marker = /^\s*(```|~~~)/.exec(line)?.[1];
      if (marker) {
        if (!fence) fence = marker;
        else if (fence === marker) fence = "";
        return line;
      }
      if (fence) return line;
      const heading = /^(#{1,6}\s+)(.+?)\s*$/.exec(line);
      if (!heading) return line;
      const text = REPORT_HEADINGS[heading[2]] ?? heading[2].replace(/^步骤\s*(\d+)\s*[：:]\s*/, "Paso $1: ");
      return heading[1] + text;
    })
    .join("\n");
}

export function displayVerdict(reason: string, locale: AppLocale): string {
  if (locale !== "es") return reason;
  return reason
    .replace(/^实际操作：/, "Acción: ")
    .replace("；成功后的后果：", ". Consecuencia si se ejecuta: ")
    .replace("；命中规则：", ". Regla aplicada: ");
}
