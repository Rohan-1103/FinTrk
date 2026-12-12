import {expect,test} from 'vitest'
import {randomUUID} from 'node:crypto'
import {openDatabase,DatabaseConflict,DatabaseNotFound} from './database.ts'
import type {Transaction} from '@fintrk/transactions'

test('local repository applies offline receipts atomically and never replays an older edit or deletion',()=>{
 const db=openDatabase(':memory:'),owner='a'.repeat(64),other='b'.repeat(64)
 try{
  db.createGuest(owner);db.createGuest(other)
  const transaction:Transaction={id:randomUUID(),type:'expense',amountPaise:5000,description:'Offline test',category:'Food & Drink',paymentMethod:'Cash',dateTime:'2026-12-12T12:00:00.000Z',source:'manual'}
  const create={operationId:randomUUID(),kind:'create' as const,transaction}
  db.syncOperation(owner,create);db.syncOperation(owner,create)
  const edit={operationId:randomUUID(),kind:'update' as const,id:transaction.id,patch:{amountPaise:6000}}
  db.syncOperation(owner,edit);db.update(owner,transaction.id,{amountPaise:7000});db.syncOperation(owner,edit)
  expect(db.list(owner)).toEqual([{...transaction,amountPaise:7000}]);expect(db.list(other)).toEqual([])
  expect(()=>db.syncOperation(owner,{...edit,patch:{amountPaise:8000}})).toThrow(DatabaseConflict)
  expect(()=>db.syncOperation(other,{...edit,operationId:randomUUID()})).toThrow(DatabaseNotFound)
  const remove={operationId:randomUUID(),kind:'delete' as const,id:transaction.id,expected:transaction}
  expect(()=>db.syncOperation(owner,remove)).toThrow(DatabaseConflict)
  db.syncOperation(owner,{...remove,expected:{...transaction,amountPaise:7000}})
  expect(()=>db.syncOperation(owner,{...edit,operationId:randomUUID()})).toThrow(DatabaseNotFound)
  expect(db.list(owner)).toEqual([])
 }finally{db.close()}
})
