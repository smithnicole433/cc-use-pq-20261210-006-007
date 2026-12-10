export async function call(path, query = {}, { signal, body } = {}) {
  const response = await fetch('/api/' + path + '?' + new URLSearchParams(query), {
    signal,
    ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body) } : {}),
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.message), { code: result.code, status: response.status });
  return result;
}

export function submissions() {
  const keys = new Map();
  return async function submit(path, data) {
    const id = JSON.stringify([path, data]);
    const request = keys.get(id) ?? 'desk-' + crypto.randomUUID();
    keys.set(id, request);
    if (keys.size > 40) keys.delete(keys.keys().next().value);
    try {
      const done = await call(path, {}, { body: { request, data } });
      keys.delete(id);
      return done;
    } catch (error) {
      if (error.status >= 400 && error.status < 500) keys.delete(id);
      throw error;
    }
  };
}
