import { expect,it } from 'vitest'
import { applyWorkspaceSnapshot, normalizeSnapshot } from '../../desktop-snapshot.js'
it('applies ordered message changes, preserves unchanged normalized objects and ignores old versions',()=>{
 const first=normalizeSnapshot({snapshotRevision:1,groups:[],messages:[{id:'a',groupId:'g',role:'user',content:'first'},{id:'b',groupId:'g',role:'user',content:'remove'}]})
 const delta={workspaceDelta:true,snapshotRevision:2,groups:[],messages:[{id:'c',groupId:'g',role:'user',content:'new'}],messageOrder:['a','c']}
 const second=applyWorkspaceSnapshot(first,delta)
 expect(second.messages.map(m=>m.id)).toEqual(['a','c'])
 expect(second.messages[0]).toBe(first.messages[0])
 expect(applyWorkspaceSnapshot(second,delta)).toBe(second)
 expect(applyWorkspaceSnapshot(second,{...delta,snapshotRevision:3,messageOrder:['missing']})).toBeNull()
})
