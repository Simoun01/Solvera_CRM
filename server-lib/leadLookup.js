import { requireAuth } from './auth.js';
import { findEmailsOnWebsite } from './emailFinder.js';

/** POST { website } → published emails and department phone lines. */
export const leadLookupHandler = requireAuth('POST', async (req, res) => {
  const website = typeof req.body?.website === 'string' ? req.body.website.trim() : '';
  if (!website || website.length > 500) {
    res.status(400).json({ error: 'A website address is required.' });
    return;
  }
  try {
    res.json(await findEmailsOnWebsite(website));
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Could not check the website.',
    });
  }
});
