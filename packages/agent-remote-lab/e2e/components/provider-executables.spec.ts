// Component projects: webkit-desktop, orchard-phone-webkit
import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';

// The providers section of a Windows computer's page: each coding agent says why it is unavailable in the reader's words, which program runs and who chose
// it, and the owner picks a program from what the Host found or types a path; a refused path is explained and changes nothing. The Relay routes are answered
// by the spec (the page reads them through the real Host client). Set PROVIDER_PATH_SHOTS=<directory> to save screenshots (the verification used /tmp/provider-paths-shots).
const shots = process.env.PROVIDER_PATH_SHOTS;
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
async function shoot(page: Page, name: string, project: string, locale: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: `${shots}/${name}-${project}-${locale}.png`, fullPage: true });
}

/** The program a coding agent runs is one disclosure away, closed until asked for. */
const showActualPaths = (page: Page) => page.locator('main .orchard-disclosure-button[aria-expanded="false"]').evaluateAll(buttons => buttons.forEach(button => (button as HTMLElement).click()));

type State = { state: 'enabled' | 'unavailable' | 'disabled'; reason?: string; reasonCode?: string; reasonData?: object; executable: object };
function relay(page: Page) {
  const choices: unknown[] = [];
  let revision = 'one';
  const providers: Record<string, { displayName: string } & State> = {
    codex: { displayName: 'Codex', state: 'unavailable', reason: 'No supported installation or reachable service was found.', reasonCode: 'not_found', reasonData: { searched: 14 }, executable: { source: 'automatic' } },
    claude: { displayName: 'Claude Code', state: 'unavailable', reason: 'old', reasonCode: 'version_too_old', reasonData: { found: '2.1.100', minimum: '2.1.247' }, executable: { source: 'setting', configuredPath: 'C:\\Users\\office\\.local\\bin\\claude.exe' } },
    copilot: { displayName: 'GitHub Copilot', state: 'enabled', executable: { source: 'automatic', path: 'C:\\Users\\office\\AppData\\Roaming\\npm\\copilot.cmd', version: '1.0.34' } },
    opencode: { displayName: 'OpenCode', state: 'unavailable', reason: 'Unavailable.', executable: { source: 'environment', configuredPath: 'D:\\tools\\opencode.exe' } },
    pi: { displayName: 'pi', state: 'disabled', executable: { source: 'automatic' } },
  };
  const snapshot = () => ({ revision, providers: Object.entries(providers).map(([providerId, value]) => ({ providerId, ...value })) });
  const candidates = [
    { path: 'C:\\Users\\office\\AppData\\Roaming\\npm\\codex.cmd', source: 'path', version: '0.155.1' },
    { path: 'C:\\Users\\office\\.local\\bin\\codex.exe', source: 'known', reasonCode: 'version_too_old', reasonData: { found: '0.100.0', minimum: '0.148.0' } },
  ];
  async function install() {
    await page.route('**/v1/remote/hosts/win/provider-settings', route => route.fulfill({ json: snapshot() }));
    await page.route('**/v1/remote/hosts/win/provider-executable**', async route => {
      const request = route.request();
      if (request.method() === 'GET') return route.fulfill({ json: { providerId: new URL(request.url()).searchParams.get('providerId'), candidates } });
      const body = request.postDataJSON() as { providerId: string; path: string | null; revision: string };
      choices.push(body);
      if (body.path !== null && !/^[A-Za-z]:\\/.test(body.path)) return route.fulfill({ status: 422, json: { error: 'Enter an absolute path.', code: 'not_absolute' } });
      if (body.path === 'C:\\Old\\codex.exe') return route.fulfill({ status: 422, json: { error: 'too old', code: 'version_too_old', data: { found: '0.147.0', minimum: '0.148.0' } } });
      revision = 'two';
      providers[body.providerId] = { ...providers[body.providerId]!, state: 'enabled', reason: undefined as never, reasonCode: undefined as never, reasonData: undefined as never,
        executable: body.path === null ? { source: 'automatic' } : { source: 'setting', configuredPath: body.path, path: body.path, version: '0.155.1' } };
      return route.fulfill({ json: snapshot() });
    });
  }
  return { install, choices };
}
const words = (zh: boolean) => zh
  ? { notFound: '没有找到。已在这台电脑的 PATH 里搜索了 14 个文件夹。', tooOld: '已安装的是 2.1.100 版，需要 2.1.247 或更新的版本。', choose: '为 Codex 选择程序', typed: '或者输入完整路径', useTyped: '使用这个路径',
    inUse: '正在使用', rejected: '已安装的是 0.147.0 版，需要 0.148.0 或更新的版本。', relative: '请输入程序的完整路径', running: '正在运行 C:\\Tools\\codex.exe，版本 0.155.1', chosen: '在这里选定的', env: '由这台电脑上的环境变量指定' }
  : { notFound: 'Not found. 14 folders on this computer\'s PATH were searched.', tooOld: 'Version 2.1.100 is installed; version 2.1.247 or newer is needed.', choose: 'Choose the program for Codex', typed: 'Or type the full path', useTyped: 'Use this path',
    inUse: 'In use', rejected: 'Version 0.147.0 is installed; version 0.148.0 or newer is needed.', relative: 'Enter the full path of the program', running: 'Running C:\\Tools\\codex.exe, version 0.155.1', chosen: 'Chosen here', env: 'Set by an environment variable on the computer' };

for (const locale of ['en', 'zh']) {
  test.describe(locale, () => {
    const w = words(locale === 'zh');
    test('says why each agent is unavailable and which program runs', async ({ page }, info) => {
      const fake = relay(page); await fake.install();
      await page.goto(`/e2e/fixtures/provider-executables.html?locale=${locale}`);
      const section = page.locator('main');
      await expect(section).toContainText(w.notFound);
      await showActualPaths(page);
      await expect(section).toContainText(w.notFound);
      await expect(section).toContainText(w.tooOld);
      await expect(section).toContainText(w.chosen);
      await expect(section).toContainText(w.env);
      await expect(section).toContainText('C:\\Users\\office\\AppData\\Roaming\\npm\\copilot.cmd');
      expect(await fits(page)).toBe(true);
      await shoot(page, 'reasons', info.project.name, locale);
    });

    test('lists what the Host found, chooses one, and a refused typed path changes nothing', async ({ page }, info) => {
      const fake = relay(page); await fake.install();
      await page.goto(`/e2e/fixtures/provider-executables.html?locale=${locale}`);
      await page.getByRole('button', { name: w.choose, exact: true }).click();
      const picker = page.locator('.lab-host-provider-picker');
      await expect(picker).toContainText('C:\\Users\\office\\AppData\\Roaming\\npm\\codex.cmd');
      await expect(picker).toContainText('0.155.1');
      await expect(picker).toContainText(locale === 'zh' ? '已安装的是 0.100.0 版' : 'Version 0.100.0 is installed');
      expect(await fits(page)).toBe(true);
      await shoot(page, 'picker', info.project.name, locale);
      const field = picker.getByLabel(w.typed);
      await field.fill('codex');
      await picker.getByRole('button', { name: w.useTyped, exact: true }).click();
      await expect(picker.getByRole('alert')).toContainText(w.relative);
      await field.fill('C:\\Old\\codex.exe');
      await picker.getByRole('button', { name: w.useTyped, exact: true }).click();
      await expect(picker.getByRole('alert')).toContainText(w.rejected);
      await expect(picker).toBeVisible();
      expect(await fits(page)).toBe(true);
      await shoot(page, 'refused', info.project.name, locale);
      await field.fill('C:\\Tools\\codex.exe');
      await picker.getByRole('button', { name: w.useTyped, exact: true }).click();
      await expect(page.locator('.lab-host-provider-picker')).toHaveCount(0);
      await showActualPaths(page);
      await expect(page.locator('main')).toContainText(w.running);
      expect(fake.choices).toEqual([
        { providerId: 'codex', path: 'codex', revision: 'one' }, { providerId: 'codex', path: 'C:\\Old\\codex.exe', revision: 'one' }, { providerId: 'codex', path: 'C:\\Tools\\codex.exe', revision: 'one' },
      ]);
      expect(await fits(page)).toBe(true);
      await shoot(page, 'chosen', info.project.name, locale);
    });

    test('a Host that cannot take the choice shows no picker', async ({ page }) => {
      const fake = relay(page); await fake.install();
      await page.goto(`/e2e/fixtures/provider-executables.html?locale=${locale}&capable=0`);
      await expect(page.locator('main')).toContainText(w.notFound);
      await expect(page.getByRole('button', { name: w.choose, exact: true })).toHaveCount(0);
    });
  });
}
