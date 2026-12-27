export class ApiError extends Error {}

async function parse(res: Response) {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    let message = "No se pudo completar la solicitud.";
    if (typeof data.error === "string") message = data.error;
    else if (typeof data.detail === "string") message = data.detail;
    else if (Array.isArray(data.detail)) {
      message = "Revisa los campos del formulario: " + data.detail
        .map((d: { loc?: unknown[]; msg?: string }) => `${(d.loc ?? []).slice(1).join(".") || "campo"} (${d.msg ?? "valor inválido"})`)
        .join(", ");
    }
    throw new ApiError(message);
  }
  return data;
}

export async function getJSON(path: string) {
  const res = await fetch(path);
  return parse(res);
}

export async function postJSON(path: string, body: unknown) {
  return sendJSON("POST", path, body);
}

export async function sendJSON(method: "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(path, {
    method,
    headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return parse(res);
}
