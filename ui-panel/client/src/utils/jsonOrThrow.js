/** 响应体。失败时抛出服务端给出的原因（{ error }），这是用户需要看到的内容 */
export async function jsonOrThrow(response) {
  if (response.ok) return response.json();
  const body = await response.json().catch(() => ({}));
  throw new Error(body.error || `HTTP error! status: ${response.status}`);
}
