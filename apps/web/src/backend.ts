export function apiUrl(path: string) {
  const url = new URL(
    process.env.TESTDOG_API_URL || `http://127.0.0.1:${process.env.TESTDOG_API_PORT || '3001'}`,
  );

  url.pathname = path;

  return url;
}

export async function configuredProviders(): Promise<('google' | 'github')[]> {
  const response = await fetch(apiUrl('/api/auth/providers'), { cache: 'no-store' });

  if (!response.ok) throw new Error('无法读取登录方式');

  return response.json();
}
