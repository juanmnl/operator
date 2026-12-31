import { describe, it, expect } from 'vitest'
import { findTask, givenTaskId, taskRef } from './task-ref'

const A = '3F9A2C1D-0b1c-4e0a-9d2f-5a6b7c8d9e0f'
const B = '77aa00ff-0b1c-4e0a-9d2f-5a6b7c8d9e0f'

describe('taskRef', () => {
  it('is the first eight characters of the id, in lower case and without its dashes', () => {
    expect(taskRef(A)).toBe('3f9a2c1d')
    expect(taskRef('task-2')).toBe('task2')
  })
})

describe('what a lane passes', () => {
  it('is read without the words and signs around the ref', () => {
    for (const given of ['3f9a2c1d', ' 3f9a2c1d ', '#3f9a2c1d', 'task 3f9a2c1d', 'Task: 3f9a2c1d', '[task 3f9a2c1d]', '`3f9a2c1d`']) {
      expect(givenTaskId(given), given).toBe('3f9a2c1d')
    }
  })
  it('names a task by its ref or its full id, and nothing when it is unknown, empty or fits two', () => {
    const tasks = [{ id: A }, { id: B }]
    expect(findTask(tasks, '3F9A2C1D')).toBe(tasks[0])
    expect(findTask(tasks, B)).toBe(tasks[1])
    expect(findTask(tasks, '00000000')).toBeUndefined()
    expect(findTask(tasks, '')).toBeUndefined()
    expect(findTask(undefined, '3f9a2c1d')).toBeUndefined()
    expect(findTask([...tasks, { id: '3f9a2c1d-ffff-4e0a-9d2f-5a6b7c8d9e0f' }], '3f9a2c1d')).toBeUndefined()
  })
})
