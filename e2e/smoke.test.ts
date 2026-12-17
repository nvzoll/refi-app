import {
  _electron as electron,
  expect,
  Locator,
  Page,
  test,
} from "@playwright/test";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { GeoPoint, getFirestore, Timestamp } from "firebase-admin/firestore";
import { generateKeyPairSync } from "crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";

const projectId = "demo-refi-e2e";
const isProjectView = (page: Page) =>
  page.url().startsWith("app://-/") && !page.url().endsWith("/tabs.html");

const serverDir = resolve(__dirname, "../server");

test("edits, sorts, filters, imports and deletes documents on the emulator", async () => {
  const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
  expect(emulatorHost).toBeTruthy();

  const tempDir = mkdtempSync(join(tmpdir(), "refi-e2e-"));
  const userDataDir = join(tempDir, "user-data");
  const keyPath = join(tempDir, "service-account.json");
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  writeFileSync(
    keyPath,
    JSON.stringify({
      type: "service_account",
      project_id: projectId,
      private_key_id: "e2e",
      private_key: privateKey,
      client_email: `e2e@${projectId}.iam.gserviceaccount.com`,
      client_id: "1",
    })
  );

  const app = initializeApp({ projectId });
  const firestore = getFirestore(app);
  const seeded = {
    at: new Timestamp(1700000000, 123456000),
    place: new GeoPoint(-12.5, -0.25),
    ref: firestore.doc("smoke/doc2"),
    literal: "__GeoPoint__1###2",
  };
  await firestore
    .doc("smoke/doc1")
    .set({ name: "before", count: 1, ...seeded });
  await firestore.doc("smoke/doc2").set({ name: "zebra", count: 2 });

  const electronApp = await electron.launch({
    executablePath: require("electron") as string,
    args: [`--user-data-dir=${userDataDir}`, "."],
    cwd: serverDir,
    env: { ...(process.env as Record<string, string>), ELECTRON_IS_DEV: "0" },
    chromiumSandbox: true,
  });

  try {
    const actualUserData = await electronApp.evaluate(({ app }) =>
      app.getPath("userData")
    );
    if (resolve(actualUserData) !== resolve(userDataDir)) {
      await electronApp.close();
      throw new Error(
        `Refusing to continue: userData is ${actualUserData}, expected ${userDataDir}`
      );
    }

    const page =
      electronApp.windows().find(isProjectView) ??
      (await electronApp.waitForEvent("window", { predicate: isProjectView }));
    await page.locator("input[type=file]").setInputFiles(keyPath);
    const row = page.getByText(projectId, { exact: true }).locator("..");
    await row.getByRole("button", { name: "Connect" }).click();
    const collectionRow = page.getByRole("treeitem", { name: "smoke" });
    const collectionRowBox = (await collectionRow.boundingBox())!;
    await collectionRow.click({
      position: {
        x: collectionRowBox.width - 10,
        y: collectionRowBox.height / 2,
      },
    });
    await expect(
      page.getByRole("treeitem", { name: "doc1", exact: true })
    ).toBeVisible();
    await page
      .getByRole("cell", { name: "before" })
      .getByRole("textbox")
      .fill("after");
    await page.getByRole("cell", { name: "after" }).getByRole("textbox").blur();
    await page.getByRole("button", { name: "Commit" }).click();

    const readDoc1 = async () =>
      (await firestore.doc("smoke/doc1").get()).data()!;
    await expect.poll(async () => (await readDoc1()).name).toBe("after");
    const saved = await readDoc1();
    expect(Object.keys(saved).sort()).toEqual([
      "at",
      "count",
      "literal",
      "name",
      "place",
      "ref",
    ]);
    expect(saved.count).toBe(1);
    expect(saved.literal).toBe(seeded.literal);
    expect(saved.at.isEqual(seeded.at)).toBe(true);
    expect(saved.place.isEqual(seeded.place)).toBe(true);
    expect(saved.ref.isEqual(seeded.ref)).toBe(true);

    await page
      .getByRole("cell", { name: "after" })
      .getByRole("textbox")
      .click();
    const specialTags = page.locator(".monaco-editor .fs-special-tag");
    await expect(specialTags).toHaveText([
      "timestamp",
      "geopoint",
      "reference",
    ]);
    const jsonEditor = page.getByRole("textbox", { name: "Editor content" });
    await jsonEditor.focus();
    await page.keyboard.press("Control+Home");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("End");
    await page.keyboard.press("End");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.type("x");
    await expect(page.getByText(/^Line 2: /)).toBeVisible();
    await expect(specialTags).toHaveCount(3);
    await page.keyboard.press("Control+z");
    await expect(page.getByText(/^Line 2: /)).not.toBeVisible();
    await expect(specialTags).toHaveCount(3);

    const exportFromMenu = async (target: Locator, label: string) => {
      const exportPath = join(tempDir, `${label}.txt`);
      const saved = electronApp.evaluate(
        ({ Menu, session }, { label, exportPath }) =>
          new Promise<string>((resolve) => {
            Menu.prototype.popup = function () {
              this.items.find((item) => item.label === label)?.click();
            };
            session.defaultSession.once("will-download", (_event, item) => {
              item.setSavePath(exportPath);
              item.once("done", () => resolve(item.getFilename()));
            });
          }),
        { label, exportPath }
      );
      await target.click({ button: "right" });
      const fileName = await saved;
      return { fileName, content: readFileSync(exportPath, "utf8") };
    };
    const exportedDoc = {
      __id__: "doc1",
      name: "after",
      count: 1,
      at: "2023-11-14T22:13:20.123456Z",
      place: "-12.5, -0.25",
      ref: "smoke/doc2",
      literal: seeded.literal,
    };
    const exportedTable = [
      exportedDoc,
      { __id__: "doc2", name: "zebra", count: 2 },
    ];
    const docCell = page.getByRole("cell", { name: "after" });
    const docJson = await exportFromMenu(docCell, "Export document as JSON");
    expect(docJson.fileName).toBe("doc1.json");
    expect(JSON.parse(docJson.content)).toEqual(exportedDoc);
    const tableJson = await exportFromMenu(
      docCell,
      "Export current table as JSON"
    );
    expect(tableJson.fileName).toBe("_smoke.json");
    expect(JSON.parse(tableJson.content)).toEqual(exportedTable);
    const tableCsv = await exportFromMenu(
      docCell,
      "Export current table as CSV"
    );
    expect(tableCsv.fileName).toBe("_smoke.csv");
    expect(tableCsv.content).toContain('"2023-11-14T22:13:20.123456Z"');
    const docCsv = await exportFromMenu(docCell, "Export document as CSV");
    expect(docCsv.fileName).toBe("doc1.csv");
    expect(docCsv.content).toContain('"-12.5, -0.25"');
    const collectionJson = await exportFromMenu(
      page.getByRole("treeitem", { name: "smoke" }).getByText("smoke"),
      "Export as JSON"
    );
    expect(JSON.parse(collectionJson.content)).toEqual(exportedTable);

    const nameHeader = page
      .getByRole("table")
      .locator("th")
      .getByText("name", { exact: true });
    const firstRow = page
      .getByRole("row")
      .filter({ has: page.getByRole("cell") })
      .first();
    await nameHeader.click();
    await expect(firstRow.getByRole("cell", { name: "after" })).toBeVisible();
    await nameHeader.click();
    await expect(firstRow.getByRole("cell", { name: "zebra" })).toBeVisible();

    await page.getByRole("button", { name: "Add Filters" }).click();
    const removeFilter = page.getByRole("button", { name: "Remove filter" });
    const filterRow = page.locator("div").filter({ has: removeFilter }).last();
    await filterRow.locator("input").first().fill("name");
    await filterRow.locator("input").last().fill("zebra");
    await page.getByRole("button", { name: "Query", exact: true }).click();

    await expect(page.getByRole("cell", { name: "zebra" })).toBeVisible();
    await expect(page.getByRole("cell", { name: "after" })).not.toBeVisible();

    const storageKeys = await page.evaluate(() => Object.keys(localStorage));
    expect(storageKeys).toContain(`project-settings/${projectId}`);
    expect(storageKeys).not.toContain("undefined");

    await removeFilter.click();
    await page.getByRole("button", { name: "Query", exact: true }).click();
    await expect(page.getByRole("cell", { name: "after" })).toBeVisible();
    await expect(page.getByRole("cell", { name: "zebra" })).toBeVisible();

    await page
      .getByRole("cell", { name: "after" })
      .getByRole("textbox")
      .click();
    await jsonEditor.focus();
    const editorLines = page.locator(".monaco-editor .view-lines");
    await page.keyboard.press("Control+Home");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("End");
    await page.keyboard.press("End");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.type("7");
    await expect(editorLines).toContainText("1234567Z");
    await jsonEditor.blur();
    await jsonEditor.focus();
    await expect(editorLines).toContainText("1234567Z");
    await page.keyboard.press("Control+z");
    await expect(editorLines).toContainText("123456Z");
    await jsonEditor.blur();

    const autoImportPath = join(tempDir, "import-auto.json");
    writeFileSync(
      autoImportPath,
      JSON.stringify([{ __id__: "auto1", name: "auto-imported" }])
    );

    await page.keyboard.press("Control+i");
    await page
      .getByRole("dialog")
      .locator("input[type=file]")
      .setInputFiles(autoImportPath);
    await page.getByRole("button", { name: /Import 1 doc/ }).click();

    const autoImported = firestore
      .collection("smoke")
      .where("name", "==", "auto-imported");
    await expect.poll(async () => (await autoImported.get()).size).toBe(1);
    const autoId = (await autoImported.get()).docs[0].id;
    expect(autoId).not.toBe("auto1");
    await expect(page.getByRole("dialog")).toBeHidden();

    const importFilePath = join(tempDir, "import.json");
    writeFileSync(
      importFilePath,
      JSON.stringify([
        { __id__: "imp1", name: "imported1", count: 100 },
        { __id__: "imp2", name: "imported2", count: 200 },
      ])
    );

    await page.keyboard.press("Control+i");
    const dialog = page.getByRole("dialog");
    await dialog.locator("input[type=file]").setInputFiles(importFilePath);
    await dialog.getByText("Auto generate ID").click();
    await expect(
      dialog.getByRole("checkbox", { name: "Auto generate ID" })
    ).not.toBeChecked();
    await page.getByRole("button", { name: /Import 2 doc/ }).click();

    await expect
      .poll(async () => (await firestore.doc("smoke/imp1").get()).data())
      .toEqual({ name: "imported1", count: 100 });
    await expect
      .poll(async () => (await firestore.doc("smoke/imp2").get()).data())
      .toEqual({ name: "imported2", count: 200 });

    const autoDocPath = `/smoke/${autoId}`;
    await page.evaluate(async (path) => {
      await (window as any).send("fs.deleteDocs", {
        docs: ["/smoke/imp1", "/smoke/imp2", path],
      });
    }, autoDocPath);

    await expect
      .poll(async () => (await firestore.doc("smoke/imp1").get()).exists)
      .toBe(false);
    await expect
      .poll(async () => (await firestore.doc("smoke/imp2").get()).exists)
      .toBe(false);
    await expect
      .poll(async () => (await firestore.doc(autoDocPath).get()).exists)
      .toBe(false);
  } finally {
    await electronApp.close();
    await deleteApp(app);
    rmSync(tempDir, { recursive: true, force: true });
  }
});
