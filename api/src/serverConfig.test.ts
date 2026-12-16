import assert from 'node:assert/strict'
import { test } from 'node:test'
import { API_HOSTNAME } from './serverConfig'

test('桌面内置 API 仅绑定本机回环地址', () => {
  assert.equal(API_HOSTNAME, '127.0.0.1')
})
