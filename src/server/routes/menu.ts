import { Hono } from 'hono';
import type { UiResponse } from '@devvit/web/shared';
import { context, scheduler } from '@devvit/web/server';

import { MAX_CYCLES, isNpcId } from '../../shared/constants';
import { assignRoles } from '../../shared/engine';
import { getCycleMs } from '../core/config';
import { createPost } from '../core/post';
import { getAllPlayers, resetForNewMatch, setState } from '../core/state';

export const menu = new Hono();

/** "Open the Manor": moderator menu action that creates a new game post. */
menu.post('/open-the-manor', async (c) => {
  try {
    const post = await createPost();

    return c.json<UiResponse>(
      {
        navigateTo: `https://reddit.com/r/${context.subredditName}/comments/${post.id}`,
      },
      200
    );
  } catch (error) {
    console.error(`Error creating post: ${error}`);
    return c.json<UiResponse>(
      {
        showToast: 'The manor could not be opened (Reddit may be rate-limiting new posts — try again shortly)',
      },
      400
    );
  }
});

/**
 * "Restart the Manor": moderator action ON a post that deals a fresh match
 * without creating a new post. Bypasses Reddit's post-creation rate limit and
 * is the reliable way to start clean during a session.
 */
menu.post('/restart-manor', async (c) => {
  try {
    const { postId } = context;
    if (!postId) throw new Error('no postId in context');

    const humans = (await getAllPlayers(postId)).filter((p) => !isNpcId(p.userId));
    if (humans.length === 0) {
      // Nobody has joined yet — just make sure it's a fresh lobby.
      await setState({ postId, phase: 'LOBBY', cycle: 0, maxCycles: MAX_CYCLES, phaseEndsAt: 0 });
      return c.json<UiResponse>({ showToast: 'The manor is empty — join to begin a match' }, 200);
    }

    const dealt = assignRoles(humans);
    const cycleMs = await getCycleMs();
    const phaseEndsAt = Date.now() + cycleMs;
    await resetForNewMatch(postId, dealt, phaseEndsAt, MAX_CYCLES);
    await scheduler.runJob({ name: 'cycle-tick', data: { postId }, runAt: new Date(phaseEndsAt) });

    return c.json<UiResponse>({ showToast: 'A new match begins — refresh the post' }, 200);
  } catch (error) {
    console.error(`Error restarting manor: ${error}`);
    return c.json<UiResponse>({ showToast: 'Could not restart the manor' }, 400);
  }
});
