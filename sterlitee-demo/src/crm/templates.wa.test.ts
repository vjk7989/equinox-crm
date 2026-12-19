import { describe, expect, it } from 'vitest'
import { approvedBodyEdited, BLANK_API, isValidApiName, MAX_API_NAME, metaApproval, triggerBlocked, validateTemplate, type TemplateInput } from './templates'
import { friendlyWaError, parseWaTemplate, toMillis, waTemplateKey } from './waTemplatesClient'

const input = (apiName: string): TemplateInput => ({ name: 'Welcome', channel: 'whatsapp', subject: '', body: 'Hi {{name}}', api: { ...BLANK_API, name: apiName }, triggers: [] })

describe('Meta approval badge', () => {
  it('maps each Meta status to a colour', () => {
    expect(metaApproval(undefined)).toMatchObject({ label: 'Not submitted', color: 'gray' })
    expect(metaApproval({ status: 'APPROVED', reason: '' })).toMatchObject({ label: 'Approved', color: 'green' })
    expect(metaApproval({ status: 'PENDING', reason: '' })).toMatchObject({ label: 'Pending', color: 'yellow' })
    expect(metaApproval({ status: 'PAUSED', reason: '' }).color).toBe('gray')
    expect(metaApproval({ status: 'DISABLED', reason: '' }).color).toBe('gray')
  })

  it('carries the rejected reason', () => {
    expect(metaApproval({ status: 'REJECTED', reason: 'INVALID_FORMAT' })).toMatchObject({ label: 'Rejected', color: 'red', reason: 'INVALID_FORMAT' })
  })
})

describe('approval warnings', () => {
  it('blocks triggers until approved', () => {
    expect(triggerBlocked(1, metaApproval({ status: 'PENDING', reason: '' }))).toBe(true)
    expect(triggerBlocked(1, metaApproval(undefined))).toBe(true)
    expect(triggerBlocked(1, metaApproval({ status: 'APPROVED', reason: '' }))).toBe(false)
    expect(triggerBlocked(0, metaApproval(undefined))).toBe(false)
  })

  it('warns only when the body of an approved template changes', () => {
    const approved = metaApproval({ status: 'APPROVED', reason: '' })
    expect(approvedBodyEdited(approved, 'Hi', 'Hello')).toBe(true)
    expect(approvedBodyEdited(approved, 'Hi', 'Hi ')).toBe(false)
    expect(approvedBodyEdited(metaApproval({ status: 'PENDING', reason: '' }), 'Hi', 'Hello')).toBe(false)
  })
})

describe('API name', () => {
  it('accepts lower_snake up to 512 characters', () => {
    expect(isValidApiName('sterlitee_welcome_2')).toBe(true)
    expect(isValidApiName('a'.repeat(MAX_API_NAME))).toBe(true)
    expect(isValidApiName('a'.repeat(MAX_API_NAME + 1))).toBe(false)
  })

  it('rejects other shapes in the editor', () => {
    for (const name of ['Welcome', '1welcome', 'wel come', 'wel-come', '_welcome']) expect(validateTemplate(input(name), []).apiName).toBeTruthy()
    expect(validateTemplate(input('welcome_msg'), []).apiName).toBeUndefined()
  })
})

describe('waTemplatesClient helpers', () => {
  it('builds the document key', () => {
    expect(waTemplateKey('welcome', 'en')).toBe('welcome_en')
  })

  it('reads times however they are stored', () => {
    expect(toMillis('2026-12-19T10:00:00.000Z')).toBe(Date.parse('2026-12-19T10:00:00.000Z'))
    expect(toMillis({ toMillis: () => 5 })).toBe(5)
    expect(toMillis({ seconds: 2 })).toBe(2000)
    expect(toMillis('nope')).toBeNull()
  })

  it('parses a stored template', () => {
    expect(parseWaTemplate({ name: 'a', language: 'en', category: 'UTILITY', status: 'rejected', reason: 'x', syncedAt: 7 })).toEqual({ name: 'a', language: 'en', category: 'UTILITY', status: 'REJECTED', reason: 'x', syncedAt: 7, statusAt: null })
  })

  it('keeps the readable server message and maps permission errors', () => {
    expect(friendlyWaError({ code: 'functions/failed-precondition', message: 'A template with this name already exists' })).toBe('A template with this name already exists')
    expect(friendlyWaError({ code: 'functions/permission-denied', message: 'Not permitted' })).toBe('You do not have permission to manage WhatsApp templates.')
  })
})
