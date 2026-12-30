/** Apps the Connectors page offers. Every remote server here was checked to answer, and "oauth" ones to allow browser sign-in. */
export type CatalogCategory = 'hub' | 'work' | 'code' | 'design' | 'money' | 'files' | 'automation' | 'research';

export interface CatalogEntry {
  id: string;
  name: string;
  desc: string;
  url: string;
  /** oauth: sign in in the browser. token: paste an access token. none: works without an account. */
  auth: 'oauth' | 'token' | 'none';
  category: CatalogCategory;
  token?: { header: string; prefix: string; label: string; link: string };
}

export const CATEGORY_LABEL: Record<CatalogCategory, string> = {
  hub: 'All your apps',
  work: 'Work and notes',
  code: 'Code and cloud',
  design: 'Design and sites',
  money: 'Payments',
  files: 'Files',
  automation: 'Automation',
  research: 'Docs and research',
};

export const CATALOG: CatalogEntry[] = [
  {
    id: 'composio',
    name: 'Composio',
    desc: 'One sign-in for 1,000+ apps: Gmail, Google Drive and Calendar, YouTube, Instagram, Discord, Slack, Spotify, LinkedIn, X and the rest you link there.',
    url: 'https://connect.composio.dev/mcp',
    auth: 'oauth',
    category: 'hub',
  },
  { id: 'zapier', name: 'Zapier', desc: 'Actions in the apps you set up in Zapier MCP.', url: 'https://mcp.zapier.com/api/mcp/mcp', auth: 'oauth', category: 'automation' },
  { id: 'notion', name: 'Notion', desc: 'Search, read and write pages and databases.', url: 'https://mcp.notion.com/mcp', auth: 'oauth', category: 'work' },
  { id: 'linear', name: 'Linear', desc: 'Issues, projects, cycles and comments.', url: 'https://mcp.linear.app/mcp', auth: 'oauth', category: 'work' },
  { id: 'atlassian', name: 'Jira and Confluence', desc: 'Atlassian issues, pages and spaces.', url: 'https://mcp.atlassian.com/v1/mcp', auth: 'oauth', category: 'work' },
  { id: 'monday', name: 'monday.com', desc: 'Boards, items and updates.', url: 'https://mcp.monday.com/mcp', auth: 'oauth', category: 'work' },
  { id: 'clickup', name: 'ClickUp', desc: 'Tasks, lists, docs and time tracking.', url: 'https://mcp.clickup.com/mcp', auth: 'oauth', category: 'work' },
  { id: 'todoist', name: 'Todoist', desc: 'Tasks, projects and due dates.', url: 'https://ai.todoist.net/mcp', auth: 'oauth', category: 'work' },
  { id: 'airtable', name: 'Airtable', desc: 'Bases, tables and records.', url: 'https://mcp.airtable.com/mcp', auth: 'oauth', category: 'work' },
  { id: 'miro', name: 'Miro', desc: 'Boards, sticky notes and diagrams.', url: 'https://mcp.miro.com/', auth: 'oauth', category: 'work' },
  { id: 'calendly', name: 'Calendly', desc: 'Event types, bookings and availability.', url: 'https://mcp.calendly.com', auth: 'oauth', category: 'work' },
  { id: 'intercom', name: 'Intercom', desc: 'Conversations, contacts and help articles.', url: 'https://mcp.intercom.com/mcp', auth: 'oauth', category: 'work' },
  { id: 'granola', name: 'Granola', desc: 'Your meeting notes and transcripts.', url: 'https://mcp.granola.ai/mcp', auth: 'oauth', category: 'work' },
  { id: 'dropbox', name: 'Dropbox', desc: 'Find, read and share files.', url: 'https://mcp.dropbox.com/mcp', auth: 'oauth', category: 'files' },
  {
    id: 'github',
    name: 'GitHub',
    desc: 'Repositories, issues, pull requests and Actions.',
    url: 'https://api.githubcopilot.com/mcp/',
    auth: 'token',
    category: 'code',
    token: { header: 'Authorization', prefix: 'Bearer ', label: 'Personal access token', link: 'https://github.com/settings/personal-access-tokens' },
  },
  { id: 'vercel', name: 'Vercel', desc: 'Projects, deployments and logs.', url: 'https://mcp.vercel.com', auth: 'oauth', category: 'code' },
  { id: 'netlify', name: 'Netlify', desc: 'Sites, deploys and environment settings.', url: 'https://netlify-mcp.netlify.app/mcp', auth: 'oauth', category: 'code' },
  { id: 'supabase', name: 'Supabase', desc: 'Projects, tables, SQL and edge functions.', url: 'https://mcp.supabase.com/mcp', auth: 'oauth', category: 'code' },
  { id: 'neon', name: 'Neon', desc: 'Postgres projects, branches and queries.', url: 'https://mcp.neon.tech/mcp', auth: 'oauth', category: 'code' },
  { id: 'prisma', name: 'Prisma Postgres', desc: 'Databases, migrations and queries.', url: 'https://mcp.prisma.io/mcp', auth: 'oauth', category: 'code' },
  { id: 'cloudflare', name: 'Cloudflare', desc: 'Workers, KV, R2 and D1 in your account.', url: 'https://bindings.mcp.cloudflare.com/mcp', auth: 'oauth', category: 'code' },
  { id: 'sentry', name: 'Sentry', desc: 'Errors, issues and releases.', url: 'https://mcp.sentry.dev/mcp', auth: 'oauth', category: 'code' },
  { id: 'posthog', name: 'PostHog', desc: 'Product analytics, flags and insights.', url: 'https://mcp.posthog.com/mcp', auth: 'oauth', category: 'code' },
  { id: 'huggingface', name: 'Hugging Face', desc: 'Models, datasets, Spaces and papers.', url: 'https://huggingface.co/mcp', auth: 'oauth', category: 'code' },
  { id: 'apify', name: 'Apify', desc: 'Ready-made scrapers and web automation.', url: 'https://mcp.apify.com', auth: 'oauth', category: 'code' },
  { id: 'canva', name: 'Canva', desc: 'Designs, templates and exports.', url: 'https://mcp.canva.com/mcp', auth: 'oauth', category: 'design' },
  { id: 'figma', name: 'Figma', desc: 'Files, frames and design details.', url: 'https://mcp.figma.com/mcp', auth: 'oauth', category: 'design' },
  { id: 'gamma', name: 'Gamma', desc: 'Presentations, docs and pages.', url: 'https://mcp.gamma.app/mcp', auth: 'oauth', category: 'design' },
  { id: 'webflow', name: 'Webflow', desc: 'Sites, pages and CMS collections.', url: 'https://mcp.webflow.com/mcp', auth: 'oauth', category: 'design' },
  { id: 'wix', name: 'Wix', desc: 'Sites, stores and bookings.', url: 'https://mcp.wix.com/mcp', auth: 'oauth', category: 'design' },
  { id: 'wordpress', name: 'WordPress.com', desc: 'Posts, pages and site settings.', url: 'https://public-api.wordpress.com/wpcom/v2/mcp/v1', auth: 'oauth', category: 'design' },
  { id: 'stripe', name: 'Stripe', desc: 'Customers, payments and invoices.', url: 'https://mcp.stripe.com', auth: 'oauth', category: 'money' },
  { id: 'paypal', name: 'PayPal', desc: 'Invoices, orders and transactions.', url: 'https://mcp.paypal.com/mcp', auth: 'oauth', category: 'money' },
  { id: 'square', name: 'Square', desc: 'Payments, catalog and orders.', url: 'https://mcp.squareup.com/sse', auth: 'oauth', category: 'money' },
  { id: 'deepwiki', name: 'DeepWiki', desc: 'Ask about any public GitHub repository.', url: 'https://mcp.deepwiki.com/mcp', auth: 'none', category: 'research' },
  { id: 'context7', name: 'Context7', desc: 'Current docs and examples for libraries.', url: 'https://mcp.context7.com/mcp', auth: 'none', category: 'research' },
  { id: 'mslearn', name: 'Microsoft Learn', desc: 'Microsoft and Azure documentation.', url: 'https://learn.microsoft.com/api/mcp', auth: 'none', category: 'research' },
  { id: 'cloudflare-docs', name: 'Cloudflare Docs', desc: 'Cloudflare developer documentation.', url: 'https://docs.mcp.cloudflare.com/mcp', auth: 'none', category: 'research' },
  { id: 'exa', name: 'Exa', desc: 'Web and code search for fresh results.', url: 'https://mcp.exa.ai/mcp', auth: 'none', category: 'research' },
];
