import { describe, it, expect, afterEach } from 'vitest';
import fs from 'fs-extra';
import path from 'path';
import os from 'os';
import { createProject } from '../../src/generators/project';
import { createModel } from '../../src/generators/model';
import { globTsFiles } from '../helpers/glob';

const dirs: string[] = [];
const tmp = async () => { const d = await fs.mkdtemp(path.join(os.tmpdir(), 'koti-proj-')); dirs.push(d); return d; };
afterEach(async () => { while (dirs.length) await fs.remove(dirs.pop()!); });

const createTestProject = async (
  framework: 'express' | 'elysia' = 'express',
  database: 'mongodb' | 'postgres' = 'mongodb',
): Promise<string> => {
  const parent = await tmp();
  const { projectPath } = await createProject({ name: `${framework}-app`, framework, database, directory: parent, skipInstall: true });
  return projectPath;
};

describe('createProject', () => {
  it('scaffolds an express project with secrets and koti.config.json (skipInstall)', async () => {
    const parent = await tmp();
    const result = await createProject({ name: 'my-api', framework: 'express', directory: parent, skipInstall: true });
    const root = path.join(parent, 'my-api');
    expect(result.projectPath).toBe(root);
    const config = await fs.readJson(path.join(root, 'koti.config.json'));
    expect(config.framework).toBe('express');
    const env = await fs.readFile(path.join(root, '.env'), 'utf-8');
    expect(env).not.toContain('REPLACE_WITH_AUTO_GENERATED_SECRET');
    expect(env).toMatch(/JWT_SECRET=[0-9a-f]{128}/);
    expect(await fs.pathExists(path.join(root, 'src', 'server.ts'))).toBe(true);
    expect(await fs.pathExists(path.join(root, 'src', 'models', 'User.ts'))).toBe(true);   // shared layer
    expect(await fs.pathExists(path.join(root, 'src', 'routes', 'auth.ts'))).toBe(true);
    expect(await fs.pathExists(path.join(root, 'node_modules'))).toBe(false);              // skipInstall honored
    const pkg = await fs.readJson(path.join(root, 'package.json'));
    expect(pkg.name).toBe('my-api');
    // Regression: generated express routes/index.ts must not reference getVersion()
    const routesIndex = await fs.readFile(path.join(root, 'src', 'routes', 'index.ts'), 'utf-8');
    expect(routesIndex).not.toContain('getVersion()');
  }, 60000);
  it('scaffolds an elysia project', async () => {
    const parent = await tmp();
    await createProject({ name: 'ely-api', framework: 'elysia', directory: parent, skipInstall: true });
    const root = path.join(parent, 'ely-api');
    expect((await fs.readJson(path.join(root, 'koti.config.json'))).framework).toBe('elysia');
    const server = await fs.readFile(path.join(root, 'src', 'server.ts'), 'utf-8');
    expect(server).toContain('Elysia');
    expect(await fs.pathExists(path.join(root, 'src', 'models', 'User.ts'))).toBe(true);
  }, 60000);
  it('scaffolded express project still contains the db-owned files', async () => {
    const dir = await createTestProject('express');
    for (const f of ['src/config/database.ts', 'src/models/User.ts', 'src/services/authService.ts', 'src/seeds/seed.ts']) {
      expect(await fs.pathExists(path.join(dir, f))).toBe(true);
    }
    expect(await fs.pathExists(path.join(dir, 'src/middleware/auditMiddleware.ts'))).toBe(false);
  }, 60000);
  it('scaffold merges db deps and env fragment (mongodb)', async () => {
    const dir = await createTestProject('express');
    const pkg = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'));
    expect(pkg.dependencies.mongoose).toBeDefined();
    expect(pkg.devDependencies['@types/mongoose']).toBeUndefined();
    const env = await fs.readFile(path.join(dir, '.env'), 'utf8');
    expect(env).toMatch(/MONGODB_URI=mongodb:\/\/localhost:27017\//);
    expect(env).not.toContain('REPLACE_WITH_AUTO_GENERATED_SECRET'); // secret contract intact
    const readme = await fs.readFile(path.join(dir, 'README.md'), 'utf8');
    expect(readme).not.toContain('<!-- DB_SETUP -->'); // marker swapped for the db's setup prose
    expect(readme).toContain('Start MongoDB');
  }, 60000);
  // The 2x2 matrix is the release gate: every framework must scaffold against
  // every database, and a postgres project must contain no mongoose at all.
  for (const fw of ['express', 'elysia'] as const) {
    for (const dbx of ['mongodb', 'postgres'] as const) {
      it(`scaffolds ${fw} + ${dbx}`, async () => {
        const dir = await createTestProject(fw, dbx);
        const cfg = JSON.parse(await fs.readFile(path.join(dir, 'koti.config.json'), 'utf8'));
        expect(cfg.database).toBe(dbx);
        const pkg = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'));
        if (dbx === 'postgres') {
          expect(pkg.dependencies['drizzle-orm']).toBeDefined();
          expect(pkg.dependencies.mongoose).toBeUndefined();
          for (const f of await globTsFiles(path.join(dir, 'src'))) {
            expect(await fs.readFile(f, 'utf8'), f).not.toMatch(/from 'mongoose'/);
          }
          expect(await fs.pathExists(path.join(dir, 'drizzle.config.ts'))).toBe(true);
          expect(await fs.pathExists(path.join(dir, 'drizzle', 'meta', '_journal.json'))).toBe(true);
          expect(await fs.readFile(path.join(dir, '.env'), 'utf8')).toMatch(/DATABASE_URL=postgres:/);
        } else {
          expect(pkg.dependencies.mongoose).toBeDefined();
          expect(pkg.dependencies['drizzle-orm']).toBeUndefined();
        }
      }, 60000);
    }
  }

  it('rejects unknown database', async () => {
    const parent = await tmp();
    await expect(createProject({ name: 'x-app', framework: 'express', database: 'mysql' as never, directory: parent, skipInstall: true }))
      .rejects.toMatchObject({ code: 'UNSUPPORTED_DATABASE' });
  });

  it('rejects bad names, bad frameworks, and existing targets', async () => {
    const parent = await tmp();
    await expect(createProject({ name: 'Bad Name', directory: parent, skipInstall: true }))
      .rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(createProject({ name: 'ok', framework: 'fastify' as any, directory: parent, skipInstall: true }))
      .rejects.toMatchObject({ code: 'UNSUPPORTED_FRAMEWORK' });
    await fs.ensureDir(path.join(parent, 'taken'));
    await fs.writeFile(path.join(parent, 'taken', 'x.txt'), 'x');
    await expect(createProject({ name: 'taken', directory: parent, skipInstall: true }))
      .rejects.toMatchObject({ code: 'DUPLICATE' });
  });

  it('express scaffold mounts all five route groups and keeps the template index', async () => {
    const dir = await createTestProject('express');
    const idx = await fs.readFile(path.join(dir, 'src', 'routes', 'index.ts'), 'utf-8');
    for (const line of [
      "router.use('/auth', authRoutes);",
      "router.use('/users', userRoutes);",
      "router.use('/tiny', tinyUrlRoutes);",
      "router.use('/documents', documentRoutes);",
      "router.use('/audit', auditRoutes);",
    ]) expect(idx, line).toContain(line);
    expect(idx).toContain('express-app');          // {{PROJECT_NAME}} substituted
    for (const f of await globTsFiles(path.join(dir, 'src'))) {
      expect(await fs.readFile(f, 'utf-8'), f).not.toContain('{{PROJECT_NAME}}');
    }
  }, 60000);

  it('express scaffold ships the full auth route set', async () => {
    const dir = await createTestProject('express');
    const auth = await fs.readFile(path.join(dir, 'src', 'routes', 'auth.ts'), 'utf-8');
    for (const route of ['/google', '/google/callback', '/verify-email', '/resend-verification', '/profile-image']) {
      expect(auth, route).toContain(route);
    }
  }, 60000);

  // routes/index.ts mounts /auth itself, so a second direct mount would attach
  // the auth router twice. Passport has to be initialized for the OAuth routes
  // the index now exposes to work at all.
  it('express server initializes passport and mounts routes once', async () => {
    const dir = await createTestProject('express');
    const server = await fs.readFile(path.join(dir, 'src', 'server.ts'), 'utf-8');
    expect(server).toContain('passport.initialize()');
    expect(server).not.toContain("app.use('/api/auth'");
    expect(server).toContain("app.use('/api', indexRoutes);");
  }, 60000);

  // The JWT contract is stateless and passport runs without sessions, so a
  // session store is dead weight the scaffold should not ask users to install.
  it('express scaffold has no dead session dependency', async () => {
    const dir = await createTestProject('express');
    const pkg = await fs.readJson(path.join(dir, 'package.json'));
    expect(pkg.dependencies['express-session']).toBeUndefined();
    expect(pkg.devDependencies['@types/express-session']).toBeUndefined();
  }, 60000);

  // passport's default `session: true` needs express-session, which the
  // stateless scaffold no longer ships, so the OAuth callback must opt out.
  it('express google callback authenticates without a session', async () => {
    const dir = await createTestProject('express');
    const auth = await fs.readFile(path.join(dir, 'src', 'routes', 'auth.ts'), 'utf-8');
    expect(auth).toMatch(/passport\.authenticate\('google',\s*\{[^}]*session:\s*false/);
    const cfg = await fs.readFile(path.join(dir, 'src', 'config', 'passport.ts'), 'utf-8');
    expect(cfg).not.toContain('serializeUser');
    expect(cfg).not.toContain('deserializeUser');
  }, 60000);

  // The user-visible defect: with no `router.use(...Routes)` anchor in the
  // generated index, every `koti model --crud` told the user to wire the route
  // up by hand.
  it('regression: model CRUD route auto-registration succeeds on a fresh express project', async () => {
    const dir = await createTestProject('express');
    const result = await createModel({
      name: 'Widget', projectRoot: dir, crud: true,
      fields: [{ name: 'title', type: 'String', required: true }],
    });
    expect(result.warnings.join('\n')).not.toContain('Could not update src/routes/index.ts');
    const idx = await fs.readFile(path.join(dir, 'src', 'routes', 'index.ts'), 'utf-8');
    expect(idx).toContain("router.use('/widget', widgetRoutes);");
  }, 60000);
});
