import { describe, expect, it, vi } from "vitest";

const write = vi.fn(async (_root: null, _path: string, _content: string) => {});
vi.mock("./backend", () => ({
  backend: async () => ({ write, read: async () => "[]" }),
}));

const store = await import("./storage");

describe("backup dei dati", () => {
  it("aspetta il salvataggio della chat e dell'indice e impedisce operazioni concorrenti", async () => {
    const order: string[] = [];
    write.mockImplementation(async (_, path) => { order.push(path); });
    const chat = store.saveChat({ id: "a", title: "Test", messages: [], createdAt: 1, updatedAt: 1 });
    const backup = store.maintainData(async () => { order.push("backup"); }, false);
    expect(store.maintaining).toBe(true);
    await expect(store.maintainData(async () => {}, false)).rejects.toThrow();
    await Promise.all([chat, backup]);
    expect(order).toEqual(["chats/a.json", "chats/index.json", "backup"]);
    expect(store.maintaining).toBe(false);
  });

  it("ferma l'aggiornamento se una scrittura in coda fallisce e permette di riprovare", async () => {
    write.mockRejectedValueOnce(new Error("disk full"));
    const save = store.saveTelegramState({});
    const install = vi.fn(async () => {});
    await expect(store.maintainData(install, true)).rejects.toThrow("disk full");
    await expect(save).rejects.toThrow("disk full");
    expect(install).not.toHaveBeenCalled();
    expect(store.maintaining).toBe(false);
    await store.maintainData(install, false);
    expect(install).toHaveBeenCalledOnce();
  });

  it("sblocca l'app se la verifica della copia fallisce", async () => {
    await expect(store.maintainData(async () => { throw new Error("checksum"); }, true)).rejects.toThrow("checksum");
    expect(store.maintaining).toBe(false);
  });
});
