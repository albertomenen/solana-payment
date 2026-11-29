// Idioma de la web (español / inglés). Prioridad: ?lang=en|es en la URL,
// después la elección guardada y, si no, el idioma del dispositivo.
export type Lang = "es" | "en";

function detect(): Lang {
  if (typeof window === "undefined") return "es";
  try {
    const q = new URLSearchParams(window.location.search).get("lang");
    if (q === "en" || q === "es") {
      localStorage.setItem("lang", q);
      return q;
    }
  } catch {
    /* sin almacenamiento */
  }
  try {
    const saved = localStorage.getItem("lang");
    if (saved === "en" || saved === "es") return saved;
  } catch {
    /* sin almacenamiento */
  }
  return navigator.language?.toLowerCase().startsWith("es") ? "es" : "en";
}

export const LANG: Lang = detect();
export const LOCALE = LANG === "en" ? "en-US" : "es-ES";

/** Texto en el idioma activo. */
export const tr = (es: string, en: string) => (LANG === "en" ? en : es);

/**
 * Cambia de idioma y recarga la página. `params` añade (o quita, con null)
 * parámetros de la URL para conservar el estado tras recargar.
 */
export function setLang(lang: Lang, params: Record<string, string | null> = {}) {
  try {
    localStorage.setItem("lang", lang);
  } catch {
    /* sin almacenamiento */
  }
  const url = new URL(window.location.href);
  url.searchParams.delete("lang");
  for (const [k, v] of Object.entries(params)) {
    if (v === null) url.searchParams.delete(k);
    else url.searchParams.set(k, v);
  }
  // Si solo cambia el hash, replace() no recarga: en ese caso, reload().
  const noHash = (u: string) => u.split("#")[0];
  if (noHash(url.toString()) === noHash(window.location.href)) window.location.reload();
  else window.location.replace(url.toString());
}
