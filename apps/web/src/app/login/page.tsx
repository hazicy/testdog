import { AuthForm } from '@/features/auth/components/AuthForm';
import { configuredProviders } from '@/backend';

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ callbackURL?: string; error?: string | string[] }>;
}) {
  const params = await searchParams;

  return (
    <AuthForm
      mode="login"
      providers={await configuredProviders()}
      callbackURL={params.callbackURL}
      oauthError={params.error}
    />
  );
}
