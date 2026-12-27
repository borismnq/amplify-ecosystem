import { useState } from "react";

export function errorText(err: unknown): string {
  if (err instanceof TypeError) {
    if (!navigator.onLine) return "Sin conexión a internet. Vuelve a intentarlo cuando se restablezca la conexión.";
    return "No se pudo conectar con el servicio. Comprueba que el entorno esté en ejecución.";
  }
  return err instanceof Error ? err.message : "Ocurrió un error inesperado.";
}

export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    setBusy(true);
    setError("");
    try {
      return await fn();
    } catch (err) {
      setError(errorText(err));
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, setError, run };
}

export function Mode({ mode }: { mode: string }) {
  if (mode === "llm") return <span className="pill live">Generado con LLM</span>;
  if (mode === "mixto") return <span className="pill">Mixto: LLM y reglas locales</span>;
  if (mode === "manual") return <span className="pill">Edición manual</span>;
  return <span className="pill">Modo local: reglas sin LLM</span>;
}

export function ErrorBox({ error }: { error: string }) {
  return error ? <p className="error" role="alert">{error}</p> : null;
}

export function download(name: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: "text/markdown;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export function formatDate(value: string) {
  return new Date(value).toLocaleString("es-PE", { dateStyle: "short", timeStyle: "short", timeZone: "America/Lima" });
}
