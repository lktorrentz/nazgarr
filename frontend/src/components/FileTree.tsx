import { ChevronRightIcon, FileIcon, FileVideoIcon, FolderIcon, FolderOpenIcon } from "lucide-react";
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";

import { useVirtualRows } from "@/hooks/use-virtual-rows";

import { HardlinkInfo } from "@/components/HardlinkInfo";
import { InfoPopover, InfoPopoverHost } from "@/components/InfoPopover";
import { RowMenuTrigger, SharedRowContextMenu, SharedRowMenu, type RowMenu, type RowMenuItem } from "@/components/RowContextMenu";
import { StateBadge, StatusBadge, StoppedBadge } from "@/components/StateBadge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { t } from "@/lib/i18n";
import { fileKey, formatBytes } from "@/lib/library-filters";
import { buildTree, filesUnder, packable, packFile, sortedChildren, type TreeFileEntry, type TreeNode } from "@/lib/fileTree";
import { isVideoPath, type PackSelection } from "@/lib/pack";
import { useInfoPopoverHandle, useRowMenuHandle, type InfoPopoverHandle, type RowMenuHandle } from "@/lib/popupHandles";
import { cn } from "@/lib/utils";

interface FlatRow {
  node: TreeNode;
  depth: number;
  open: boolean;
}

// Voci facoltative del menu contestuale di una riga (tasto destro), es.
// "Upload / reseed" sui torrent orfani: nessuna voce, nessun menu.
export interface TreeRowActions {
  file?: (file: TreeFileEntry) => RowMenuItem[]
  folder?: (node: TreeNode) => RowMenuItem[]
}

// I video sceglibili sotto una cartella, calcolati una volta per nodo: i
// nodi sono nuovi a ogni albero, quelli vecchi escono con lui dalla WeakMap.
const PACKABLE_UNDER = new WeakMap<TreeNode, TreeFileEntry[]>();

function packableUnder(node: TreeNode): TreeFileEntry[] {
  let videos = PACKABLE_UNDER.get(node);
  if (!videos) {
    videos = filesUnder(node).filter(packable);
    PACKABLE_UNDER.set(node, videos);
  }
  return videos;
}

// onPick riceve SHIFT (dal clic, non dal change: lì non c'è). Più grande su
// touch: a 14 px una casella è difficile da centrare col dito.
function PackCheckbox({ checked, indeterminate = false, label, onPick }: { checked: boolean; indeterminate?: boolean; label: string; onPick: (shift: boolean) => void }) {
  return (
    <input
      type="checkbox"
      aria-label={label}
      className="size-3.5 shrink-0 accent-primary pointer-coarse:size-5"
      checked={checked}
      ref={(el) => {
        if (el) el.indeterminate = indeterminate;
      }}
      onClick={(e) => {
        e.stopPropagation();
        onPick(e.shiftKey);
      }}
      onChange={() => {}}
    />
  );
}

// Lo spazio di una casella assente, per allineare le righe.
const CHECKBOX_SPACER = <span className="size-3.5 shrink-0 pointer-coarse:size-5" />;

function FileBadges({ file, duplicate, popover }: { file: TreeFileEntry; duplicate: boolean; popover: InfoPopoverHandle }) {
  if (file.excluded) {
    // Escluso = fuori da ogni controllo: nessuno stato, nessun "duplicate".
    return (
      <StatusBadge status="excluded" compact>
        {t("library.excluded")}
      </StatusBadge>
    );
  }
  return (
    <>
      {file.state === "seeding_elsewhere" && (file.elsewhere_trackers?.length ?? 0) > 0 ? (
        // Su quali tracker: al passaggio del mouse o al tocco.
        <InfoPopover
          handle={popover}
          content={
            <div className="grid gap-1">
              <p>{t("library.seedingElsewhereTitle")}</p>
              {file.elsewhere_trackers?.map((label) => (
                <p key={label} className="font-medium">{label}</p>
              ))}
            </div>
          }
        >
          <StateBadge state={file.state} compact />
        </InfoPopover>
      ) : (
        <StateBadge state={file.state} compact />
      )}
      {file.stopped && <StoppedBadge compact />}
      {file.state === "orphan_torrent" && file.linked_paths.length === 0 && (
        // Né in seed né in libreria: nessuna identità, quindi mai cercato
        // sui tracker; di solito spazio che si può recuperare.
        <StatusBadge status="unmatched" compact>
          {t("library.notInLibrary")}
        </StatusBadge>
      )}
      {(file.seeding_copies?.length ?? 0) > 0 && (
        // Da dove è in seed: al passaggio del mouse o al tocco, non solo in un title.
        <InfoPopover
          handle={popover}
          content={
            <div className="grid gap-1">
              <p>{t("library.seedingCopyTitle")}</p>
              {file.seeding_copies?.map((path) => (
                <p key={path} className="font-mono break-all">{path}</p>
              ))}
            </div>
          }
        >
          <StatusBadge status="seeding" compact>
            {t("library.seedingCopy")}
          </StatusBadge>
        </InfoPopover>
      )}
      {duplicate && (
        <StatusBadge status="duplicate" compact>
          {t("library.duplicate")}
        </StatusBadge>
      )}
    </>
  );
}

// Lo stato della casella del pack di una riga: nessuna casella (niente video
// sceglibili), vuota, piena, o a metà (una cartella con una parte scelta).
type PackMark = "none" | "off" | "some" | "on";

const FOCUS_RING = "rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50";

interface TreeRowProps {
  node: TreeNode;
  depth: number;
  open: boolean;
  withMenu: boolean;
  picking: boolean;
  pack: PackMark;
  duplicate: boolean;
  openable: boolean;
  onToggle: (path: string) => void;
  onOpen: (file: TreeFileEntry) => void;
  onPick: (node: TreeNode, shift: boolean) => void;
  menu: RowMenuHandle;
  popover: InfoPopoverHandle;
}

// Una riga dell'albero. memo, con props tutte stabili o valori semplici: un
// tasto nella ricerca, una casella del pack, la scheda di dettaglio aperta
// ridisegnano solo le righe che cambiano davvero. Niente menu né popover di
// Base UI per riga: quelli condivisi dell'albero (SharedRowContextMenu,
// SharedRowMenu, InfoPopoverHost) la trovano dal data-row-menu o dal payload
// del trigger. data-row-key è l'id per la finestra (useVirtualRows): da lì
// la riga si misura e si ritrova.
const TreeRow = memo(function TreeRow({
  node, depth, open, withMenu, picking, pack, duplicate, openable, onToggle, onOpen, onPick, menu, popover,
}: TreeRowProps) {
  // Rientro più stretto sul telefono: a 1.25rem per livello tre
  // cartelle si mangiavano metà riga.
  const indent = {
    "--indent": `${depth * 0.75 + 0.5}rem`,
    "--indent-sm": `${depth * 1.25 + 0.5}rem`,
  } as React.CSSProperties;
  const indentClass = "max-w-0 pl-(--indent) sm:pl-(--indent-sm)";
  const menuCell = withMenu && (
    <TableCell className="px-1 text-right">
      <RowMenuTrigger handle={menu} id={node.path} className="text-muted-foreground" />
    </TableCell>
  );
  if (!node.file) {
    return (
      <TableRow
        data-row-menu={node.path}
        data-row-key={node.path}
        // Cartelle aperte con uno sfondo tendente al primary: a colpo
        // d'occhio si vede cosa è esploso e cosa no (anche col pulsante
        // del nome, aria-expanded, che altrimenti la colorerebbe di grigio).
        className={cn(
          "cursor-pointer text-xs",
          open && "bg-primary/5 hover:bg-primary/10 has-aria-expanded:bg-primary/5 has-aria-expanded:hover:bg-primary/10",
        )}
        onClick={() => onToggle(node.path)}
      >
        <TableCell className={indentClass} style={indent}>
          <div className="flex items-center gap-1.5">
            {picking && (pack === "none" ? CHECKBOX_SPACER : (
              <PackCheckbox
                label={t("pack.selectFolder")}
                checked={pack === "on"}
                indeterminate={pack === "some"}
                onPick={() => onPick(node, false)}
              />
            ))}
            {/* Il nome è il pulsante che apre e chiude, anche da tastiera; il
                clic sulla riga resta la scorciatoia col mouse. */}
            <button
              type="button"
              aria-expanded={open}
              className={cn("flex min-w-0 items-center gap-1.5 text-left", FOCUS_RING)}
              onClick={(e) => {
                e.stopPropagation();
                onToggle(node.path);
              }}
            >
              <ChevronRightIcon className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
              {open ? <FolderOpenIcon className="size-3.5 shrink-0 text-primary" /> : <FolderIcon className="size-3.5 shrink-0 text-primary" />}
              <span className="truncate font-medium pointer-coarse:break-all pointer-coarse:whitespace-normal">{node.name}</span>
            </button>
            <span className="ml-1.5 flex shrink-0 items-center gap-2 text-muted-foreground">
              <span aria-hidden>·</span>
              {t("library.filesCount", { count: node.fileCount })}
              <span className="tabular-nums sm:hidden">· {formatBytes(node.sizeBytes)}</span>
            </span>
          </div>
        </TableCell>
        <TableCell className="hidden sm:table-cell" />
        <TableCell className="hidden text-right text-xs text-muted-foreground tabular-nums sm:table-cell">{formatBytes(node.sizeBytes)}</TableCell>
        {menuCell}
      </TableRow>
    );
  }
  const file = node.file;
  const pickable = picking && pack !== "none";
  const nameClass = "truncate text-xs pointer-coarse:break-all pointer-coarse:whitespace-normal";
  return (
    <TableRow
      data-row-menu={node.path}
      data-row-key={node.path}
      className={cn(file.excluded && "opacity-60", (openable || pickable) && "cursor-pointer", picking && "select-none")}
      onClick={pickable ? (e) => onPick(node, e.shiftKey) : openable ? () => onOpen(file) : undefined}
    >
      <TableCell className={indentClass} style={indent}>
        <div className={cn("flex items-center gap-1.5", picking ? "pl-0" : "pl-5")}>
          {picking && (pickable ? (
            <PackCheckbox label={file.relative_path} checked={pack === "on"} onPick={(shift) => onPick(node, shift)} />
          ) : (
            CHECKBOX_SPACER
          ))}
          {picking && <span className="w-1" />}
          {isVideoPath(node.name) ? <FileVideoIcon className="size-3.5 shrink-0 text-muted-foreground" /> : <FileIcon className="size-3.5 shrink-0 text-muted-foreground" />}
          {/* Su touch il nome intero va a capo: il title lì non si vede. Con
              una scheda da aprire il nome è un pulsante, raggiungibile da tastiera. */}
          {openable && !picking ? (
            <button
              type="button"
              className={cn("min-w-0 text-left", nameClass, FOCUS_RING)}
              title={file.relative_path}
              onClick={(e) => {
                e.stopPropagation();
                onOpen(file);
              }}
            >
              {node.name}
            </button>
          ) : (
            <span className={nameClass} title={file.relative_path}>
              {node.name}
            </span>
          )}
          <HardlinkInfo linkedPaths={file.linked_paths} handle={popover} />
        </div>
        <div className={cn("mt-1 flex flex-wrap items-center gap-1.5 sm:hidden", picking ? "pl-0" : "pl-5")}>
          <FileBadges file={file} duplicate={duplicate} popover={popover} />
          <span className="text-xs text-muted-foreground tabular-nums">{formatBytes(file.size_bytes)}</span>
        </div>
      </TableCell>
      <TableCell className="hidden sm:table-cell">
        {/* A capo se i badge non stanno nella colonna, larga fissa (table-fixed). */}
        <div className="flex flex-wrap items-center gap-1.5">
          <FileBadges file={file} duplicate={duplicate} popover={popover} />
        </div>
      </TableCell>
      <TableCell className="hidden text-right text-xs tabular-nums sm:table-cell">{formatBytes(file.size_bytes)}</TableCell>
      {menuCell}
    </TableRow>
  );
});

interface FileTreeProps {
  files: TreeFileEntry[];
  expandAll?: boolean;
  duplicateKeys?: Set<string>;
  onOpenFile?: (file: TreeFileEntry) => void;
  actions?: TreeRowActions;
  selection?: PackSelection;
  // Quando cambia è un'altra lista (i filtri, la ricerca): la vista non
  // tiene ferma la riga in cima. Di default i file stessi; FileBrowser passa
  // i filtri, così un aggiornamento dei dati in background (un seed finito,
  // un'esclusione) lascia la vista sulla stessa riga.
  resetKey?: unknown;
}

// Se una riga ha qualcosa da raggiungere col Tab, montata o no: lo stesso
// conto di TreeRow (il nome di una cartella, il nome di un file da aprire,
// la casella del pack, l'icona degli hardlink, il badge delle copie in seed,
// il pulsante "⋯").
function hasControls(row: FlatRow, opts: { withMenu: boolean; picking: boolean; pickable: boolean; openable: boolean }): boolean {
  const file = row.node.file;
  if (!file) return true;
  return opts.withMenu || opts.pickable || (opts.openable && !opts.picking) || file.linked_paths.length > 0
    || (!file.excluded && (file.seeding_copies?.length ?? 0) > 0)
    || (!file.excluded && (file.elsewhere_trackers?.length ?? 0) > 0);
}

// memo: FileBrowser si ridisegna a ogni tasto della ricerca (il passaggio
// urgente di useDeferredValue, coi filtri vecchi) e all'apertura della scheda;
// con le stesse props l'albero resta com'è.
export const FileTree = memo(function FileTree({ files, expandAll = false, duplicateKeys, onOpenFile, actions, selection, resetKey }: FileTreeProps) {
  const picking = selection?.active ?? false;
  // Cartelle il cui stato aperto/chiuso differisce dal default (aperte al
  // primo livello, chiuse sotto) — così il default resta quello anche
  // quando i dati cambiano, senza dover pre-popolare un Set di path.
  const [toggled, setToggled] = useState<Set<string>>(() => new Set());
  const tree = useMemo(() => buildTree(files), [files]);

  const rows = useMemo(() => {
    const out: FlatRow[] = [];
    const walk = (node: TreeNode, depth: number) => {
      for (const child of sortedChildren(node)) {
        const open = !child.file && (expandAll || depth < 1 !== toggled.has(child.path));
        out.push({ node: child, depth, open });
        if (open) walk(child, depth + 1);
      }
    };
    walk(tree, 0);
    return out;
  }, [tree, toggled, expandAll]);

  // I video sceglibili nell'ordine mostrato, per SHIFT+clic.
  const orderedPackable = useMemo(
    () => rows.filter(({ node }) => node.file && packable(node.file)).map(({ node }) => packFile(node.file as TreeFileEntry)),
    [rows],
  );
  // Le righe ricevono callback stabili: i valori del render più recente
  // li leggono da qui, al momento del clic.
  const latest = useRef({ selection, orderedPackable, onOpenFile });
  useLayoutEffect(() => {
    latest.current = { selection, orderedPackable, onOpenFile };
  });

  const toggle = useCallback(
    (path: string) =>
      setToggled((prev) => {
        const next = new Set(prev);
        if (next.has(path)) next.delete(path);
        else next.add(path);
        return next;
      }),
    [],
  );
  const openFile = useCallback((file: TreeFileEntry) => latest.current.onOpenFile?.(file), []);
  const pick = useCallback((node: TreeNode, shift: boolean) => {
    const { selection: current, orderedPackable: ordered } = latest.current;
    if (!current) return;
    if (node.file) {
      current.pick(packFile(node.file), shift, ordered);
      return;
    }
    const videos = packableUnder(node);
    const picked = videos.filter((f) => current.has(packFile(f))).length;
    current.setMany(videos.map(packFile), picked < videos.length);
  }, []);

  const menuHandle = useRowMenuHandle();
  const popoverHandle = useInfoPopoverHandle();
  const byPath = useMemo(() => new Map(rows.map(({ node }) => [node.path, node])), [rows]);

  // Il pulsante ⋯ ha una colonna sua solo se c'è un menu (le viste con useTreeMenu).
  const withMenu = actions?.file != null || actions?.folder != null;
  const isOpenable = (node: TreeNode) => onOpenFile != null && node.file?.tmdb_id != null && node.file.content_type != null;
  const packMark = (node: TreeNode): PackMark => {
    if (!picking || !selection) return "none";
    if (node.file) return packable(node.file) ? (selection.has(packFile(node.file)) ? "on" : "off") : "none";
    const videos = packableUnder(node);
    if (videos.length === 0) return "none";
    const picked = videos.filter((f) => selection.has(packFile(f))).length;
    return picked === 0 ? "off" : picked === videos.length ? "on" : "some";
  };

  // Solo le righe nella parte visibile e attorno sono nel DOM, al posto
  // delle altre uno spazio della loro altezza: con una ricerca tutto l'albero
  // si apre, e le righe possono essere decine di migliaia. Restano montate
  // anche la riga col fuoco e quella con un menu o un popover aperto; il Tab
  // e le frecce raggiungono anche le righe smontate (useVirtualRows).
  const keys = useMemo(() => rows.map(({ node }) => node.path), [rows]);
  const [menuRow, setMenuRow] = useState<string | null>(null);
  const virtual = useVirtualRows({
    keys,
    resetKey: resetKey ?? files,
    pinned: menuRow,
    hasControls: (index) => {
      const row = rows[index];
      return hasControls(row, {
        withMenu, picking, openable: isOpenable(row.node),
        pickable: picking && row.node.file != null && packable(row.node.file),
      });
    },
  });
  // Le voci del menu di una riga, calcolate solo quando il menu si apre.
  const menuFor = (path: string): RowMenu | null => {
    const node = byPath.get(path);
    if (!node) return null;
    return node.file
      ? { title: node.file.relative_path, items: actions?.file?.(node.file) ?? [] }
      : { title: node.path, items: actions?.folder?.(node) ?? [] };
  };

  if (files.length === 0) {
    return <p className="p-4 text-sm text-muted-foreground">{t("library.noFilesMatchFilters")}</p>;
  }

  const body = virtual.slots.map((slot) => {
    if (slot.kind === "gap") {
      // Lo spazio delle righe smontate: la barra di scorrimento resta quella
      // dell'albero intero.
      return (
        <tr key={slot.key} aria-hidden data-row-gap style={{ height: slot.height }}>
          <td colSpan={withMenu ? 4 : 3} className="p-0" />
        </tr>
      );
    }
    const { node, depth, open } = rows[slot.index];
    return (
      <TreeRow
        key={node.path}
        node={node}
        depth={depth}
        open={open}
        withMenu={withMenu}
        picking={picking}
        pack={packMark(node)}
        duplicate={node.file != null && duplicateKeys?.has(fileKey(node.file)) === true}
        openable={isOpenable(node)}
        onToggle={toggle}
        onOpen={openFile}
        onPick={pick}
        menu={menuHandle}
        popover={popoverHandle}
      />
    );
  });
  // Il corpo è la lista della finestra. overflow-anchor: none: la vista la
  // tiene ferma useVirtualRows (sulla riga in cima); l'ancoraggio del browser
  // correggerebbe una seconda volta.
  const bodyProps = { ref: virtual.bodyRef, onKeyDownCapture: virtual.onKeyDownCapture, className: "font-mono [overflow-anchor:none]" };

  // table-fixed: le colonne le decide l'intestazione, non le righe montate;
  // con la finestra, una riga con molti badge che entra ed esce allargava e
  // stringeva la colonna Stato mentre si scorre.
  return (
    <>
      <Table className="table-fixed">
        <TableHeader>
          <TableRow>
            <TableHead>{t("library.columnName")}</TableHead>
            {/* Sotto sm stato e dimensione vanno sotto il nome: con le loro
                colonne al nome non restava spazio. */}
            <TableHead className="hidden w-56 sm:table-cell">{t("library.columnState")}</TableHead>
            <TableHead className="hidden w-28 text-right sm:table-cell">{t("library.columnSize")}</TableHead>
            {/* La larghezza del pulsante "⋯" più il padding: su touch è più
                grande (size-9), e la colonna fissa più stretta sporgeva
                dalla tabella, che sul telefono scorreva di lato. */}
            {withMenu && <TableHead className="w-8 px-1 pointer-coarse:w-11" />}
          </TableRow>
        </TableHeader>
        {/* Mono per tutto il corpo: nomi di cartelle e file allineati, come in un terminale. */}
        {withMenu ? (
          <SharedRowContextMenu menuFor={menuFor} onOpenChange={setMenuRow} render={<TableBody {...bodyProps} />}>
            {body}
          </SharedRowContextMenu>
        ) : (
          <TableBody {...bodyProps}>{body}</TableBody>
        )}
      </Table>
      {withMenu && <SharedRowMenu handle={menuHandle} menuFor={menuFor} />}
      <InfoPopoverHost handle={popoverHandle} />
    </>
  );
});
