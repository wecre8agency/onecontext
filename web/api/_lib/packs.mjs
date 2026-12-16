// Curated auto-skill packs (Pro and Team). Each pack is a reviewed set of public SKILL.md sources, pinned
// by path; the CLI imports them through the same redaction + injection screen as `onecontext skill add`.
// Bump a pack's `version` whenever its contents change: `onecontext skill packs update` re-imports it.
const S = (repo, path) => Object.freeze({ repo, path, skill: path.split('/').pop() });

export const PACKS = Object.freeze([
  Object.freeze({
    id: 'engineering-core', version: '2026.12.1', name: 'Engineering core',
    description: 'Plan, test-first, debug from root cause, verify before done, review before merge.',
    skills: Object.freeze([
      S('obra/superpowers', 'skills/writing-plans'),
      S('obra/superpowers', 'skills/test-driven-development'),
      S('obra/superpowers', 'skills/systematic-debugging'),
      S('obra/superpowers', 'skills/verification-before-completion'),
      S('obra/superpowers', 'skills/requesting-code-review'),
    ]),
  }),
  Object.freeze({
    id: 'frontend', version: '2026.12.1', name: 'Frontend & React',
    description: 'React/Next.js performance, composition patterns, UI guidelines and distinctive frontend design.',
    skills: Object.freeze([
      S('vercel-labs/agent-skills', 'skills/react-best-practices'),
      S('vercel-labs/agent-skills', 'skills/composition-patterns'),
      S('vercel-labs/agent-skills', 'skills/web-design-guidelines'),
      S('anthropics/skills', 'skills/frontend-design'),
      S('anthropics/skills', 'skills/webapp-testing'),
    ]),
  }),
  Object.freeze({
    id: 'product-and-specs', version: '2026.12.1', name: 'Product & specs',
    description: 'Pressure-test ideas, write specs and PRDs, and get grilled on a plan before building.',
    skills: Object.freeze([
      S('obra/superpowers', 'skills/brainstorming'),
      S('mattpocock/skills', 'skills/productivity/grill-me'),
      S('mattpocock/skills', 'skills/engineering/to-spec'),
      S('bmad-code-org/BMAD-METHOD', 'skills/method/bmad-agent-pm'),
      S('bmad-code-org/BMAD-METHOD', 'skills/method/bmad-agent-architect'),
    ]),
  }),
  Object.freeze({
    id: 'backend-and-security', version: '2026.12.1', name: 'Backend & security',
    description: 'API design, security review, and building MCP servers.',
    skills: Object.freeze([
      S('affaan-m/ECC', 'skills/api-design'),
      S('affaan-m/ECC', 'skills/security-review'),
      S('anthropics/skills', 'skills/mcp-builder'),
    ]),
  }),
  Object.freeze({
    id: 'documents', version: '2026.12.1', name: 'Documents & office files',
    description: 'Read and write PDF, Word, PowerPoint and Excel files.',
    skills: Object.freeze([
      S('anthropics/skills', 'skills/pdf'),
      S('anthropics/skills', 'skills/docx'),
      S('anthropics/skills', 'skills/pptx'),
      S('anthropics/skills', 'skills/xlsx'),
    ]),
  }),
]);
