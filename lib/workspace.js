export const workspaceDefaults = Object.freeze({
  institutionType: 'corporate', visitorsEnabled: true, appointmentsEnabled: true, queueEnabled: true,
  welcomeText: '', logoPath: '', displayTheme: 'standard'
});
const types = ['corporate', 'healthcare', 'government', 'banking', 'education', 'other'];
const themes = ['standard', 'calm', 'high-contrast'];
export function workspaceInput(input, current, text, fail) {
  const next = {};
  for (const [field, choices] of [['institutionType', types], ['displayTheme', themes]]) {
    const value = input[field] === undefined ? current[field] : input[field];
    if (!choices.includes(value)) fail(400, `Invalid ${field}.`);
    next[field] = value;
  }
  for (const field of ['visitorsEnabled', 'appointmentsEnabled', 'queueEnabled']) {
    const value = input[field] === undefined ? current[field] : input[field];
    if (typeof value !== 'boolean') fail(400, `Invalid ${field}.`);
    next[field] = value;
  }
  next.welcomeText = input.welcomeText === undefined ? current.welcomeText : text(input, 'welcomeText', false, 160);
  next.logoPath = input.logoPath === undefined ? current.logoPath : text(input, 'logoPath', false, 120);
  if (next.logoPath && !/^\/branding\/[A-Za-z0-9_-]+\.(png|svg)$/.test(next.logoPath)) fail(400, 'Use a bundled PNG or SVG under /branding for the logo.');
  return next;
}
export function workspaceCategories(settings) {
  return settings.institutionType === 'healthcare' ? [...new Set([...settings.categories, 'Patient'])] : settings.categories;
}
export function publicWorkspace(settings) {
  return Object.fromEntries(Object.keys(workspaceDefaults).map(key => [key, settings[key]]));
}
