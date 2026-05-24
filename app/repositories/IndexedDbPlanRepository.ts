import { normalizeWorkspace, type PlanWorkspace } from "../../shared/plan.js";
import type { PlanRepository } from "./PlanRepository.js";

const databaseName = "mikroplan";
const storeName = "records";
const workspaceKey = "workspace";

export class IndexedDbPlanRepository implements PlanRepository {
  async load(): Promise<PlanWorkspace | null> {
    const database = await openDatabase();
    const record = await requestToPromise<unknown>(
      database.transaction(storeName, "readonly").objectStore(storeName).get(workspaceKey),
    );
    database.close();

    return record ? normalizeWorkspace(record) : null;
  }

  async save(workspace: PlanWorkspace): Promise<void> {
    const database = await openDatabase();
    const transaction = database.transaction(storeName, "readwrite");
    transaction.objectStore(storeName).put(normalizeWorkspace(workspace), workspaceKey);
    await transactionToPromise(transaction);
    database.close();
  }
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);

    request.onupgradeneeded = () => {
      request.result.createObjectStore(storeName);
    };

    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

function transactionToPromise(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.onabort = () => reject(transaction.error);
    transaction.onerror = () => reject(transaction.error);
    transaction.oncomplete = () => resolve();
  });
}
