import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const output = fileURLToPath(new URL('../site/docs/', import.meta.url));
const pages = [
  ['docs/skill.md','skill','Let your agent set it up','A skill for Claude Code, Codex and other agents that sets up, configures and troubleshoots Local Inference Hub.'],
  ['docs/npm.md','installation','Installation','Install the npm CLI, run the gateway, use its dashboard and upgrade safely.'],
  ['README.md','gateway','Gateway and API','Architecture, configuration, OpenAI-compatible requests and CLI jobs.'],
  ['docs/providers.md','providers','Configure providers','Set up official CLI routes, local llama.cpp, metered API providers and workspaces.'],
  ['docs/windows.md','windows','Windows deployment','Configure the worker, firewall, TLS and Task Scheduler.'],
  ['docs/connect.md','connect','Connect a server','Let services on your server use the hub over SSH, with no open port, certificate or firewall rule on the worker.'],
  ['docs/dashboard.md','dashboard','Docker dashboard','Deploy the isolated browser dashboard, trust the gateway certificate and manage credentials.'],
  ['docs/budgets.md','budgets','Usage and budgets','Configure limits, estimate costs, monitor usage and reconcile verified charges.'],
  ['docs/hermes.md','hermes','Hermes integration','Integrate your gateway with a trusted orchestration server.'],
  ['docs/production-review.md','production','Production readiness','Review operational risks, recovery, security and acceptance tests.'],
  ['SECURITY.md','security','Security policy','Trusted-LAN boundaries and private vulnerability reporting.'],
  ['CONTRIBUTING.md','contributing','Contributing','Join the project, run tests and submit changes.'],
  ['CODE_OF_CONDUCT.md','code-of-conduct','Code of conduct','Community standards for contributors.'],
  ['docs/roadmap.md','roadmap','Roadmap','Community development priorities.'],
  ['CHANGELOG.md','changelog','Changelog','Version history and important changes.'],
  ['LICENSE','license','MIT license','License terms for using and contributing to Local Inference Hub.']
];
const routes = new Map(pages.map(([file, slug]) => [file, '/docs/' + slug]));
const github = 'https://github.com/ianchak/local-inference-hub/blob/main/';
rmSync(output, {recursive:true,force:true});
mkdirSync(output,{recursive:true});
for (const [file, slug, title, description] of pages) {
  let body = readFileSync(resolve(root,file),'utf8').replace(/\r\n/g,'\n');
  if (file === 'LICENSE') body = '# MIT license\n\n' + body;
  body = body.replace(/\]\(([^\s)]+)\)/g, (original, href) => {
    if (/^(?:https?:|mailto:|#|\/)/i.test(href)) return original;
    const index = href.indexOf('#'), path = index < 0 ? href : href.slice(0,index), hash = index < 0 ? '' : href.slice(index);
    const target = posix.normalize(posix.join(posix.dirname(file),path));
    // Pictures are files of the site itself.
    if (target.startsWith('website/public/')) return '](' + target.slice('website/public'.length) + ')';
    const route = routes.get(target);
    return '](' + (route ?? github + target) + hash + ')';
  });
  const fm = ['---','title: '+JSON.stringify(title),'description: '+JSON.stringify(description),'seo:','  openGraph:','    image:','      url: /social-preview.jpg','      width: 1280','      height: 640','      alt: Local Inference Hub branded gateway architecture','---',''].join('\n');
  writeFileSync(resolve(output,slug+'.md'), fm + body);
}
console.log('Synchronized '+pages.length+' documentation pages from repository source.');
