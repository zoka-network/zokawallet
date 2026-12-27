/* tslint:disable */
/* eslint-disable */

export class WebWallet {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Una dirección más para dar a otra persona: quienes pagan a dos
     * direcciones distintas no pueden saber que pagaron a la misma billetera.
     * Hasta ocho; cada una es un descifrado más por salida leída. Lee los
     * pagos a la nueva desde el próximo bloque, así que hay que crearla antes
     * de darla. Devuelve su número.
     */
    addAddress(): number;
    /**
     * Lee una página de `/scan2` (tiene que empezar en [`WebWallet::next`]);
     * devuelve la punta que tenía el servidor. Cada bloque se compara con su
     * cabecera: una página que esconde o inventa una salida se rechaza.
     */
    addPage(bytes: Uint8Array | number[]): number;
    /**
     * La dirección completa número `index` (0 es la principal).
     */
    addressAt(index: number): string;
    /**
     * Igual que [`WebWallet::address_record`], para la dirección número
     * `index`: así su corta también sirve.
     */
    addressRecordAt(index: number): string;
    /**
     * El registro de la dirección corta para `POST /address`, con su
     * estampilla Argon2id (unos segundos: llamarla en un Worker).
     */
    addressRecord(): string;
    /**
     * La dirección completa (unos 1.760 caracteres).
     */
    address(): string;
    /**
     * Cuántas direcciones lee: la principal y las que se sumaron.
     */
    addresses(): number;
    /**
     * Descarta pasos pendientes que aún no se probaron (por ejemplo, si falló un paso).
     */
    clearQueue(): void;
    /**
     * [`WebWallet::confirm_checkpoint`] en un ensayo de la mainnet antes de su
     * génesis: sus checkpoints firman el hash de su bloque 1, que la página
     * pasa en `genesis` (el que lee de la cadena). Con el génesis compilado
     * vale ese y `genesis` no cambia nada; la testnet no lo usa.
     */
    confirmCheckpointOnGenesis(json: string, genesis: string): boolean;
    /**
     * [`WebWallet::confirm_checkpoint_on_genesis`] en un ensayo que firma con
     * sus propias claves: `authority` es el texto de su archivo de autoridad
     * (el formato de `crates/zoka-light/authority/quantic-mainnet.json`), que
     * la página trae desde que se armó, nunca del servidor. Vale solo para la
     * mainnet antes de su génesis, como `ZOKA_CHECKPOINT_AUTHORITY_FILE` en el
     * nodo y en el teléfono: con el génesis compilado se ignoran `genesis` y
     * `authority`.
     */
    confirmCheckpointOnRehearsal(json: string, genesis: string, authority: string): boolean;
    /**
     * Verifica la firma del checkpoint (el JSON de `/checkpoint`) y confirma
     * lo leído contra él. `true` si esa altura ya se leyó.
     */
    confirmCheckpoint(json: string): boolean;
    /**
     * El estado leído, para guardarlo (cifrado) y seguir desde ahí.
     */
    encodeState(): Uint8Array;
    inSync(): boolean;
    /**
     * Solo lo recibido, sin saldo ni gastos. Se deriva de la misma cuenta:
     * no hay que configurar ni migrar la billetera.
     */
    incomingViewKey(): string;
    /**
     * Los bytes del último pago probado, para `POST /transactions`.
     */
    lastTransaction(): Uint8Array;
    /**
     * `state`: lo que devolvió [`WebWallet::encode_state`] la última vez, o
     * vacío para leer la cadena desde el bloque 1.
     */
    constructor(phrase: string, network: number, state: Uint8Array | number[]);
    /**
     * La altura del próximo bloque que necesita: pedir `/scan2?from=<next>`.
     */
    next(): number;
    /**
     * Planifica un pago que puede dividirse en varias transacciones disjuntas
     * de hasta 8 notas cada una. Luego cada paso se prueba con
     * [`WebWallet::prove_next`] para mostrar avance y guardar el estado tras
     * cada envío aceptado.
     */
    planMulti(to: string, amount_atoms: bigint, memo: string): string;
    /**
     * Prueba y reserva el próximo paso planificado por [`WebWallet::plan_multi`].
     */
    proveNext(): string;
    /**
     * Arma y prueba (STARK, segundos) un pago a la dirección completa `to`,
     * y reserva sus notas. Devuelve `{txid, amount_atoms, fee_atoms,
     * expiry}`; los bytes para `POST /transactions`, con
     * [`WebWallet::last_transaction`]. Si la red lo rechaza: [`WebWallet::release`].
     */
    prove(to: string, amount_atoms: bigint, memo: string): string;
    /**
     * La comisión de un pago de `amount_atoms`, o por qué no alcanza.
     * Divide automáticamente en varias transacciones de hasta 8 notas cuando
     * el monto excede una sola.
     */
    quote(amount_atoms: bigint): string;
    /**
     * La red rechazó el pago: sus notas vuelven a estar disponibles.
     */
    release(): void;
    /**
     * La dirección corta número `index`.
     */
    shortAddressAt(index: number): string;
    /**
     * La dirección corta: la que se comparte y va en el QR.
     */
    shortAddress(): string;
    /**
     * Saldo, punta, verificación, pago pendiente e historial, en JSON
     * (montos en átomos: 1 ZKA = 1.000.000).
     */
    status(): string;
    /**
     * Muestra el saldo de la dirección principal a quien la tenga, sin poder
     * gastar. Cada dirección tiene la suya.
     */
    viewKey(): string;
}

/**
 * `"full"`, `"short"`, `"integrated"` o `""` si no es una dirección de
 * `network`.
 */
export function addressKind(text: string, network: number): string;

/**
 * La clave AES-256 que cifra la frase y el estado en el navegador: Argon2id
 * de la contraseña con `salt` (al azar, de cada bóveda), `memory_kib` KiB y
 * `iterations` pasadas, en un carril. Con 64 MiB y 3 pasadas tarda alrededor
 * de un segundo: llamarla en el Worker.
 */
export function deriveKey(password: string, salt: Uint8Array | number[], memory_kib: number, iterations: number): Uint8Array;

/**
 * La corta que lleva una dirección integrada (la de un exchange), para
 * resolverla como cualquier corta; `""` si no lo es.
 */
export function integratedShort(text: string, network: number): string;

/**
 * El código de cliente de una dirección integrada, en decimal (un `u64` no
 * entra en un número de JavaScript); `""` si no lo es.
 */
export function integratedTag(text: string, network: number): string;

/**
 * Si la dirección completa `full` (la que devuelve `/address/<corta>`) es la
 * de la corta `short`: un servidor no puede cambiar el destinatario.
 */
export function matchesShort(full: string, short: string, network: number): boolean;

/**
 * 24 palabras nuevas, de 256 bits del generador del navegador.
 */
export function newPhrase(): string;

/**
 * El QR de `text` con corrección M, como el de ZKAPriv: `[ancho, módulos…]`,
 * un byte por módulo (1 = oscuro), fila por fila y sin el margen.
 */
export function qrMatrix(text: string): Uint8Array;

/**
 * La corta de una dirección completa de `network`, para mostrar a quién se
 * paga; `""` si no lo es.
 */
export function shortOf(full: string, network: number): string;

/**
 * El memo de un pago a una dirección integrada: `zoka-tag:<código>` y la
 * nota de quien paga en la línea siguiente. Falla si no entra en 512 bytes.
 */
export function tagMemo(tag: string, note: string): string;

/**
 * Cómo se llama la moneda en `network`: `ZOKA` en la mainnet, `ZKA` en las
 * otras. Los montos son los mismos; cambia solo lo que se lee.
 */
export function ticker(network: number): string;

export function validPhrase(phrase: string): boolean;

/**
 * El texto del que sale el Zoka ID de `text` (`docs/ZOKA-ID.md`): en la
 * mainnet la dirección entera, con su código de cliente; en las otras redes
 * la corta. `""` si no es una dirección de `network`.
 */
export function zokaIdInput(text: string, network: number): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_webwallet_free: (a: number, b: number) => void;
    readonly addressKind: (a: number, b: number, c: number) => [number, number];
    readonly deriveKey: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly integratedShort: (a: number, b: number, c: number) => [number, number];
    readonly integratedTag: (a: number, b: number, c: number) => [number, number];
    readonly matchesShort: (a: number, b: number, c: number, d: number, e: number) => number;
    readonly newPhrase: () => [number, number, number, number];
    readonly qrMatrix: (a: number, b: number) => [number, number, number, number];
    readonly shortOf: (a: number, b: number, c: number) => [number, number];
    readonly tagMemo: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly ticker: (a: number) => [number, number];
    readonly validPhrase: (a: number, b: number) => number;
    readonly webwallet_addAddress: (a: number) => [number, number, number];
    readonly webwallet_addPage: (a: number, b: number, c: number) => [number, number, number];
    readonly webwallet_address: (a: number) => [number, number, number, number];
    readonly webwallet_addressAt: (a: number, b: number) => [number, number, number, number];
    readonly webwallet_addressRecord: (a: number) => [number, number, number, number];
    readonly webwallet_addressRecordAt: (a: number, b: number) => [number, number, number, number];
    readonly webwallet_addresses: (a: number) => number;
    readonly webwallet_clearQueue: (a: number) => void;
    readonly webwallet_confirmCheckpoint: (a: number, b: number, c: number) => [number, number, number];
    readonly webwallet_confirmCheckpointOnGenesis: (a: number, b: number, c: number, d: number, e: number) => [number, number, number];
    readonly webwallet_confirmCheckpointOnRehearsal: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number];
    readonly webwallet_encodeState: (a: number) => [number, number, number, number];
    readonly webwallet_inSync: (a: number) => number;
    readonly webwallet_incomingViewKey: (a: number) => [number, number, number, number];
    readonly webwallet_lastTransaction: (a: number) => [number, number, number, number];
    readonly webwallet_new: (a: number, b: number, c: number, d: number, e: number) => [number, number, number];
    readonly webwallet_next: (a: number) => number;
    readonly webwallet_planMulti: (a: number, b: number, c: number, d: bigint, e: number, f: number) => [number, number, number, number];
    readonly webwallet_prove: (a: number, b: number, c: number, d: bigint, e: number, f: number) => [number, number, number, number];
    readonly webwallet_proveNext: (a: number) => [number, number, number, number];
    readonly webwallet_quote: (a: number, b: bigint) => [number, number];
    readonly webwallet_release: (a: number) => void;
    readonly webwallet_shortAddress: (a: number) => [number, number, number, number];
    readonly webwallet_shortAddressAt: (a: number, b: number) => [number, number, number, number];
    readonly webwallet_status: (a: number) => [number, number];
    readonly webwallet_viewKey: (a: number) => [number, number, number, number];
    readonly zokaIdInput: (a: number, b: number, c: number) => [number, number];
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
