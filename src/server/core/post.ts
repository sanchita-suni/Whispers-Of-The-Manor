/**
 * Creates a fresh game post and seeds it. One post = one match: the post IS the
 * game room, and its comment thread is the game's public record.
 */

import { context, reddit } from '@devvit/web/server';

import { MAX_CYCLES } from '../../shared/constants';
import { seedComments } from './prose';
import { setState } from './state';

export const createPost = async () => {
  const { subredditName } = context;
  if (!subredditName) throw new Error('subredditName is required to create a post');

  const post = await reddit.submitCustomPost({
    subredditName,
    title: 'Whispers of the Manor — someone in this house is lying',
  });

  // The match record: LOBBY until the first player joins.
  await setState({
    postId: post.id,
    phase: 'LOBBY',
    cycle: 0,
    maxCycles: MAX_CYCLES,
    phaseEndsAt: 0,
  });

  // The opening testimony, so the thread is never empty for the first arrival:
  // the coroner's report, the solicitor's stakes, and one staff statement.
  //
  // Posted as ONE comment on purpose. Reddit rate-limits an app account to
  // roughly one comment every few seconds, so firing three in a row drops two
  // of them; a single combined comment always lands.
  try {
    await reddit.submitComment({
      id: post.id,
      text: seedComments().join('\n\n---\n\n'),
      runAs: 'APP',
    });
  } catch (error) {
    console.error(`[manor:${post.id}] seed comment failed:`, error);
  }

  console.log(`[manor:${post.id}] manor opened in r/${subredditName}`);
  return post;
};
