const store = {
  get(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode or full: carry on without */ } },
};
export { store };

/** Calls the API. Throws an Error whose message can be shown to the fan. */
export async function api(method, path, body) {
  const token = store.get('session')?.token;
  let res;
  try {
    res = await fetch(path, {
      method, headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body),
    });
  } catch {
    throw new Error("Can't reach the server. Check your connection and try again");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? 'Something went wrong. Try again'), { status: res.status });
  return data;
}
