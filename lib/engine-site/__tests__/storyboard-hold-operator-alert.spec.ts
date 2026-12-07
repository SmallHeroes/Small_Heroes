/**
 * D (Omer, 2026-12-07): a held storyboard must leave one accessible operator alert, never a duplicate on retry or replay, with no story,
 * child or image content, visible only to the allowlisted operator of the deployment that holds it. This pins the existing R3-7 in-app alert
 * for the storyboard hold path. A push channel (email or message) is NOT here: it needs a destination and an outbox decision (see CURRENT.md).
 */
import {afterEach,describe,expect,it,vi} from 'vitest';
import {NextRequest} from 'next/server';
import {engineTestDb} from './engine-test-db';
import {openEngineInfrastructureCase} from '../failure-policy';
import {listEngineOperatorNotices} from '../operator-notices';
import {handleEngineOperator} from '../operator-http';
import {ENGINE_STORYBOARD_HELD} from '../contract';
import {engineFailureDiagnosis} from '../failure-diagnosis';
const stores:Awaited<ReturnType<typeof engineTestDb>>[]=[];
afterEach(async()=>{for(const s of stores.splice(0))await s.pg.close();vi.restoreAllMocks();});
describe('a storyboard hold leaves one accessible operator alert (synthetic ports, no sends)',()=>{
 it('opens once, survives retry and replay as the same alert, carries ids and codes only, and is visible only to the allowlisted operator',async()=>{
  const s=await engineTestDb();stores.push(s);
  const warning=vi.spyOn(console,'warn').mockImplementation(()=>{});
  const diagnosis=engineFailureDiagnosis(Object.assign(Error(ENGINE_STORYBOARD_HELD),{code:ENGINE_STORYBOARD_HELD}));
  // The worker's hold, then the same hold again (a retried invocation and a replay of the saved receipts both reach this write).
  for(let i=0;i<3;i++)await s.db.$transaction(tx=>openEngineInfrastructureCase(tx,'synthetic_order','storyboard',ENGINE_STORYBOARD_HELD,diagnosis));
  const notices=await listEngineOperatorNotices(s.db);
  expect(notices).toHaveLength(1);
  expect(notices[0]).toMatchObject({orderId:'synthetic_order',domain:'storyboard',code:ENGINE_STORYBOARD_HELD,scope:'engine_site_infrastructure'});
  expect(Object.keys(notices[0]).sort()).toEqual(['caseId','code','createdAt','domain','noticeSha256','orderId','scope','updatedAt','version']);
  const count=async(sql:string)=>Number((await s.pg.query<any>(sql)).rows[0].n);
  expect(await count(`SELECT count(*) AS n FROM "ExceptionCase" WHERE "orderId"='synthetic_order' AND "activeKey" IS NOT NULL`)).toBe(1);
  // The open is logged once (the operator's signal), never once per retry.
  expect(warning.mock.calls.filter(c=>String(c[0]).includes('Engine operator case opened'))).toHaveLength(1);
  // Only the allowlisted operator of this deployment sees it (a QA Preview and production each list their own database's cases).
  const ports:any={db:s.db,parent:async()=>({id:'synthetic_operator'}),operatorIds:['synthetic_operator'],fulfillmentEnabled:true,storage:()=>({}),fulfillment:()=>({})};
  const request=()=>new NextRequest('https://app.example.invalid/api/engine-site/v1/review?view=cases');
  expect((await handleEngineOperator(request(),null,{...ports,operatorIds:[]})).status).toBe(404);
  const response=await handleEngineOperator(request(),null,ports);
  expect(response.status).toBe(200);
  const data=await response.json();
  expect(data.cases).toHaveLength(1);
  expect(data.cases[0]).toMatchObject({orderId:'synthetic_order',domain:'storyboard',code:ENGINE_STORYBOARD_HELD});
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  // No refund or money action, and no outbound notification row.
  expect(await s.db.refundAttempt.findMany()).toHaveLength(0);
  expect(await count('SELECT count(*) AS n FROM "DeliveryOutbox"')).toBe(0);
 });
});
