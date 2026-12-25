# Contract provenance

These Solidity files are **verbatim copies** of the SIC contracts from
[siccfo/sic-escrow](https://github.com/siccfo/sic-escrow), taken unmodified from
`main` at commit `834b12def092c0008672f57defca35391e0a1e04` on 2026-12-25.

| File | Upstream path | SHA-256 |
| --- | --- | --- |
| `SicSupportedChain.sol` | `src/SicSupportedChain.sol` | `472b23c53580c999b74afd791d8c2d373e5863daf5b63fb855133c268af6cfca` |
| `MockUSDC.sol` | `src/MockUSDC.sol` | `c9cc67f513f584c1c207b80a0290352f54ec77441497a41c964ea924b9163b98` |
| `SICEscrow.sol` | `src/SICEscrow.sol` | `cb07e21811deb7ea67fb412a96af3c7e072d3c07dc24fa635aa8e0ce7d7e93a6` |

They are vendored only so the local demo can compile and deploy them on a local
chain without cloning the upstream repository at run time. Nothing here is
modified; `src/SICEscrow.sol` upstream is also explicitly off-limits for
modification per [bounty issue #111](https://github.com/siccfo/sic-escrow/issues/111).

License: MIT (same as upstream). Upstream disclaimer: the SIC contracts are
AI-reviewed only and have **not** been independently audited. These copies are
used exclusively for local demos with `MockUSDC`; never point real funds at a
local deployment.