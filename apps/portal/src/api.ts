export class ApiError extends Error {}

async function parse(res: Response) {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = typeof data.error === "string" ? data.error : typeof data.detail === "string" ? data.detail : "No se pudo completar la solicitud.";
    throw new ApiError(message);
  }
  return data;
}

export async function getJSON(path: string) {
  const res = await fetch(path);
  return parse(res);
}

export async function postJSON(path: string, body: unknown) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return parse(res);
}
