import packageJson from "../../package.json";

const currentYear = new Date().getFullYear();

export const APP_CONFIG = {
  name: "ARTEX",
  version: packageJson.version,
  copyright: `© ${currentYear}, ARTEX.`,
  meta: {
    title: "ARTEX — Consola autónoma de pentesting",
    description: "Consola autónoma de pruebas de penetración impulsada por LLM",
  },
};
