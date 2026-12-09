'use strict';

/** Output schemas for `quilltap chats` (see ../schemas.js). */

const str = { type: 'string' };
const strOrNull = { type: ['string', 'null'] };
const int = { type: 'integer' };
const idName = { type: 'object', required: ['id', 'name'], properties: { id: str, name: strOrNull } };
const idTitle = { type: 'object', required: ['id', 'title'], properties: { id: str, title: strOrNull } };

const KINDS = { enum: ['message', 'staff', 'tool', 'event'] };

/** One message as `chats show` and `chats export` give it. */
const message = {
  type: 'object',
  required: ['id', 'createdAt', 'speaker', 'role', 'kind', 'content'],
  additionalProperties: false,
  properties: { id: str, createdAt: str, speaker: strOrNull, role: strOrNull, kind: KINDS, content: strOrNull },
};

/** A chat's card: its participants with the profile each seat uses. */
const card = {
  type: 'object',
  required: ['id', 'title', 'chatType', 'participants'],
  properties: {
    id: str,
    title: strOrNull,
    chatType: str,
    participants: {
      type: 'array',
      items: {
        type: 'object',
        required: ['name', 'controlledBy', 'connectionProfile'],
        additionalProperties: false,
        properties: {
          name: strOrNull,
          controlledBy: { enum: ['llm', 'user'] },
          connectionProfile: { anyOf: [{ type: 'null' }, idName] },
        },
      },
    },
  },
};

const transcript = {
  type: 'object',
  required: ['chat', 'messages'],
  additionalProperties: false,
  properties: { chat: card, messages: { type: 'array', items: message } },
};

module.exports = {
  /** `chats ls`: one row per chat, newest message first. */
  ChatList: {
    type: 'array',
    items: {
      type: 'object',
      required: ['id', 'title', 'chatType', 'messageCount', 'lastMessageAt', 'project', 'participants'],
      additionalProperties: false,
      properties: {
        id: str,
        title: strOrNull,
        chatType: str,
        messageCount: int,
        lastMessageAt: strOrNull,
        project: { anyOf: [{ type: 'null' }, idName] },
        participants: {
          type: 'array',
          items: {
            type: 'object',
            required: ['name', 'controlledBy'],
            additionalProperties: false,
            properties: { name: strOrNull, controlledBy: { enum: ['llm', 'user'] } },
          },
        },
      },
    },
  },

  /** `chats show`: the card and a page of messages, oldest first. */
  ChatShow: transcript,

  /** `chats grep`: one hit per message, or with --by-chat one row per chat. */
  ChatGrepHits: {
    type: 'array',
    items: {
      anyOf: [
        {
          type: 'object',
          required: ['chat', 'message', 'snippet'],
          additionalProperties: false,
          properties: {
            chat: idTitle,
            message: {
              type: 'object',
              required: ['id', 'createdAt', 'speaker', 'role', 'kind'],
              additionalProperties: false,
              properties: { id: str, createdAt: str, speaker: strOrNull, role: strOrNull, kind: KINDS },
            },
            snippet: str,
          },
        },
        {
          type: 'object',
          required: ['chat', 'hits', 'lastHitAt'],
          additionalProperties: false,
          properties: { chat: idTitle, hits: int, lastHitAt: str },
        },
      ],
    },
  },

  /** `chats export`: the whole transcript, or with --out what was written. */
  ChatExport: {
    anyOf: [
      transcript,
      {
        type: 'object',
        required: ['out', 'format', 'bytes', 'messages'],
        additionalProperties: false,
        properties: { out: str, format: { enum: ['md', 'txt', 'json'] }, bytes: int, messages: int },
      },
    ],
  },
};
