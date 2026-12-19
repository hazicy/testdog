import { browserlessConfigSchema } from '@testdog/contracts/integrations/browserless';
import { connectBrowserless } from '@testdog/drivers/web/browserless';
import { browserConnection, type BrowserProvider } from '@testdog/drivers/web/providers/contracts';

export const browserlessProvider: BrowserProvider = {
  id: 'browserless',
  supportedBrowsers: ['chromium'],
  async connect(_target, config, signal) {
    const browser = await connectBrowserless(browserlessConfigSchema.parse(config), signal);

    return browserConnection(browser, 'browserless');
  },
};
