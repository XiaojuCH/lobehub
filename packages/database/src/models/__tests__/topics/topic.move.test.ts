import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { agents, messages, sessions, topics, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { TopicModel } from '../../topic';

const userId = 'topic-move-user';
const otherUserId = 'topic-move-user-2';
const serverDB: LobeChatDatabase = await getTestDB();
const topicModel = new TopicModel(serverDB, userId);

describe('TopicModel - batchMoveToAgent', () => {
  beforeEach(async () => {
    await serverDB.delete(users);
    await serverDB.transaction(async (tx) => {
      await tx.insert(users).values([{ id: userId }, { id: otherUserId }]);
      await tx.insert(agents).values([
        { id: 'source-agent', userId, title: 'Source' },
        { id: 'target-agent', userId, title: 'Target' },
      ]);
    });
  });

  afterEach(async () => {
    await serverDB.delete(users);
  });

  it('moves topics and their messages to the target agent', async () => {
    await serverDB.transaction(async (tx) => {
      await tx.insert(topics).values([
        { id: 'topic-1', userId, agentId: 'source-agent' },
        { id: 'topic-2', userId, agentId: 'source-agent' },
        { id: 'topic-keep', userId, agentId: 'source-agent' },
      ]);
      await tx.insert(messages).values([
        { id: 'msg-1', userId, role: 'user', topicId: 'topic-1', agentId: 'source-agent' },
        { id: 'msg-2', userId, role: 'assistant', topicId: 'topic-1', agentId: 'source-agent' },
        { id: 'msg-3', userId, role: 'user', topicId: 'topic-2', agentId: 'source-agent' },
        { id: 'msg-keep', userId, role: 'user', topicId: 'topic-keep', agentId: 'source-agent' },
      ]);
    });

    await topicModel.batchMoveToAgent(['topic-1', 'topic-2'], 'target-agent');

    const movedTopics = await serverDB
      .select()
      .from(topics)
      .where(eq(topics.agentId, 'target-agent'));
    expect(movedTopics.map((t) => t.id).sort()).toEqual(['topic-1', 'topic-2']);

    // The untouched topic still belongs to the source agent.
    const keptTopic = await serverDB.select().from(topics).where(eq(topics.id, 'topic-keep'));
    expect(keptTopic[0].agentId).toBe('source-agent');

    // Messages of moved topics are reassigned; the kept topic's message is not.
    const movedMessages = await serverDB
      .select()
      .from(messages)
      .where(eq(messages.agentId, 'target-agent'));
    expect(movedMessages.map((m) => m.id).sort()).toEqual(['msg-1', 'msg-2', 'msg-3']);

    const keptMessage = await serverDB.select().from(messages).where(eq(messages.id, 'msg-keep'));
    expect(keptMessage[0].agentId).toBe('source-agent');
  });

  it('clears sessionId on moved topics and messages to detach from the source session', async () => {
    await serverDB.transaction(async (tx) => {
      await tx.insert(sessions).values([{ id: 'old-session', userId }]);
      await tx
        .insert(topics)
        .values([{ id: 'topic-s', userId, agentId: 'source-agent', sessionId: 'old-session' }]);
      await tx.insert(messages).values([
        {
          id: 'msg-s',
          userId,
          role: 'user',
          topicId: 'topic-s',
          agentId: 'source-agent',
          sessionId: 'old-session',
        },
      ]);
    });

    await topicModel.batchMoveToAgent(['topic-s'], 'target-agent');

    const [topic] = await serverDB.select().from(topics).where(eq(topics.id, 'topic-s'));
    expect(topic.agentId).toBe('target-agent');
    expect(topic.sessionId).toBeNull();

    const [message] = await serverDB.select().from(messages).where(eq(messages.id, 'msg-s'));
    expect(message.agentId).toBe('target-agent');
    expect(message.sessionId).toBeNull();
  });

  it('does not move topics or messages belonging to another user', async () => {
    await serverDB.transaction(async (tx) => {
      // shared agent ids so the only guard is ownership
      await tx.insert(topics).values([
        { id: 'mine', userId, agentId: 'source-agent' },
        { id: 'theirs', userId: otherUserId, agentId: 'source-agent' },
      ]);
      await tx.insert(messages).values([
        { id: 'msg-mine', userId, role: 'user', topicId: 'mine', agentId: 'source-agent' },
        {
          id: 'msg-theirs',
          userId: otherUserId,
          role: 'user',
          topicId: 'theirs',
          agentId: 'source-agent',
        },
      ]);
    });

    await topicModel.batchMoveToAgent(['mine', 'theirs'], 'target-agent');

    const [theirTopic] = await serverDB.select().from(topics).where(eq(topics.id, 'theirs'));
    expect(theirTopic.agentId).toBe('source-agent');

    const [theirMsg] = await serverDB.select().from(messages).where(eq(messages.id, 'msg-theirs'));
    expect(theirMsg.agentId).toBe('source-agent');

    const [myTopic] = await serverDB.select().from(topics).where(eq(topics.id, 'mine'));
    expect(myTopic.agentId).toBe('target-agent');
  });

  it('is a no-op when given an empty topic list', async () => {
    await serverDB.insert(topics).values([{ id: 'topic-noop', userId, agentId: 'source-agent' }]);

    await topicModel.batchMoveToAgent([], 'target-agent');

    const [topic] = await serverDB.select().from(topics).where(eq(topics.id, 'topic-noop'));
    expect(topic.agentId).toBe('source-agent');
  });
});
