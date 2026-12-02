import { describe, expect, it } from 'vitest';
import { makeLead } from '../../src/shared/importer';
import { cleanTailored, DEFAULT_TAILOR_MODEL, isTailorModel, tailorClipboardPrompt, tailorLead, tailorSystem, tailorUser, TAILOR_MODELS } from '../../src/shared/tailor';
import { normalizeSettings } from '../../src/shared/types';

const lead = makeLead({ name: 'Elena Petrova', company: 'Balkan Freight', title: 'Head of Procurement', industry: 'Logistics', country: 'Bulgaria', mobile: '+359 88 412 7730', work: '02 555 0100', email: 'elena@example.com', linkedin: 'linkedin.com/in/elena', notes: 'Met at the Sofia expo' }, 'L', 1);
const PITCH = 'Hi {first name}, this is {my name}.\nWe help {industry} companies cut freight costs.';

describe('what is sent to Claude', () => {
  it('shares the details needed for the pitch and leaves out phone numbers, email and LinkedIn', () => {
    const t = tailorLead(lead);
    expect(t).toEqual({ name: 'Elena Petrova', company: 'Balkan Freight', title: 'Head of Procurement', industry: 'Logistics', country: 'Bulgaria', notes: 'Met at the Sofia expo' });
    const all = tailorClipboardPrompt({ pitch: PITCH, rules: 'Keep it short.', repName: 'Filip', lead: t });
    for (const secret of ['359', '0100', 'elena@example.com', 'linkedin.com']) expect(all).not.toContain(secret);
    for (const wanted of ['Elena Petrova', 'Head of Procurement', 'Balkan Freight', 'Logistics', 'Bulgaria', 'Met at the Sofia expo']) expect(all).toContain(wanted);
  });
  it('keeps the part that is the same for every lead separate from the lead', () => {
    const a = tailorSystem({ pitch: PITCH, rules: 'Keep it short.', repName: 'Filip' });
    expect(a).toContain(`<script>\n${PITCH}\n</script>`);
    expect(a).toContain("The rep's own instructions (these take priority over the guidance above):\nKeep it short.");
    expect(a).toContain("The rep's name is Filip.");
    expect(a).toContain('Do not invent facts');
    expect(a).not.toContain('Elena');
    // No rules and no name: those parts are simply left out.
    const bare = tailorSystem({ pitch: PITCH, rules: '  ', repName: '' });
    expect(bare).not.toContain('own instructions');
    expect(bare).not.toContain("rep's name is");
    expect(tailorUser(tailorLead(lead))).toBe(
      'Tailor the script for this person.\n\n<lead>\nName: Elena Petrova\nJob title: Head of Procurement\nCompany: Balkan Freight\nIndustry: Logistics\nCountry: Bulgaria\nNotes from earlier contact: Met at the Sofia expo\n</lead>',
    );
    expect(tailorUser({ name: '', company: '', title: '', industry: '', country: '', notes: '' })).toContain('Nothing is known about this lead');
  });
  it('tidies an answer pasted back from a chat', () => {
    expect(cleanTailored('  Hi Elena.\r\nSecond line.  ')).toBe('Hi Elena.\nSecond line.');
    expect(cleanTailored('```\nHi Elena.\n```')).toBe('Hi Elena.');
    expect(cleanTailored('```text\nHi Elena.\n```')).toBe('Hi Elena.');
    expect(cleanTailored('<script>\nHi Elena.\n</script>')).toBe('Hi Elena.');
    expect(cleanTailored('')).toBe('');
  });
  it('offers known models and keeps settings in range', () => {
    expect(TAILOR_MODELS.map((m) => m.id)).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']);
    expect(DEFAULT_TAILOR_MODEL).toBe('claude-opus-5-5');
    expect(isTailorModel('claude-sonnet-5-5')).toBe(true);
    expect(isTailorModel('gpt-x')).toBe(false);
    expect(normalizeSettings({})).toMatchObject({ tailorRules: '', tailorAuto: false });
    expect(normalizeSettings({ tailorRules: 'x'.repeat(5000), tailorAuto: 1 as unknown as boolean }).tailorRules).toHaveLength(4000);
  });
});
