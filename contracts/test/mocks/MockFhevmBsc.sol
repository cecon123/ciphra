// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FheType} from "@fhevm/solidity/lib/FheType.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {ERC7984ERC20Wrapper} from "@openzeppelin/confidential-contracts/token/ERC7984/extensions/ERC7984ERC20Wrapper.sol";

/// @notice Deterministic local ACL mock etched at ZamaConfig's local ACL address (`0x50157CFfD6bBFA2DECe204a89ec419c23ef5755D`).
contract MockZamaACL {
    address public constant COPROCESSOR = 0xe3a9105a3a932253A70F126eb1E3b589C643dD24;

    error SenderNotAllowed(bytes32 handle, address sender);

    mapping(bytes32 handle => mapping(address account => bool)) public persistentAllowed;
    mapping(bytes32 handle => mapping(address account => bool)) public transientAllowed;
    mapping(bytes32 handle => bool) public publicDecryptable;

    function allowTransient(bytes32 ciphertext, address account) external {
        if (ciphertext != bytes32(0) && msg.sender != COPROCESSOR && !isAllowed(ciphertext, msg.sender)) {
            revert SenderNotAllowed(ciphertext, msg.sender);
        }
        transientAllowed[ciphertext][account] = true;
    }

    function allow(bytes32 handle, address account) external {
        if (handle != bytes32(0) && !isAllowed(handle, msg.sender)) {
            revert SenderNotAllowed(handle, msg.sender);
        }
        persistentAllowed[handle][account] = true;
    }

    function cleanTransientStorage() external {}

    function isAllowed(bytes32 handle, address account) public view returns (bool) {
        if (handle == bytes32(0)) return true;
        return persistentAllowed[handle][account] || transientAllowed[handle][account];
    }

    function persistAllowed(bytes32 handle, address account) external view returns (bool) {
        if (handle == bytes32(0)) return true;
        return persistentAllowed[handle][account];
    }

    function allowForDecryption(bytes32[] memory handlesList) external {
        for (uint256 i = 0; i < handlesList.length; i++) {
            publicDecryptable[handlesList[i]] = true;
        }
    }

    function isAllowedForDecryption(bytes32 handle) external view returns (bool) {
        return publicDecryptable[handle];
    }

    function isAccountDenied(address) external pure returns (bool) {
        return false;
    }
}

/// @notice Deterministic local FHEVM Coprocessor etched at `0xe3a9105a3a932253A70F126eb1E3b589C643dD24` on chainId 31337.
/// @dev    Stores exact clear values behind opaque `bytes32` handles and automatically grants transient
///         ACL permission to `msg.sender` on newly produced handles, mirroring real Zama FHEVM semantics.
contract MockZamaCoprocessor {
    MockZamaACL public constant ACL = MockZamaACL(0x50157CFfD6bBFA2DECe204a89ec419c23ef5755D);

    error InvalidInputProof();

    uint256 private _nonce = 1;
    mapping(bytes32 handle => uint256 value) private _values;
    mapping(bytes32 handle => FheType fheType) private _types;
    mapping(bytes32 handle => bool exists) private _initialized;
    mapping(bytes32 externalHandle => uint256 clearVal) private _stagedInputs;
    mapping(bytes32 externalHandle => address boundUser) private _stagedUsers;

    error HandleTypeMismatch();

    function checkHandleType(bytes32 handle, FheType expectedType) external view {
        if (handle != bytes32(0) && _initialized[handle] && _types[handle] != expectedType) {
            revert HandleTypeMismatch();
        }
    }

    function getInputVerifierAddress() external pure returns (address) {
        return address(0x1111111111111111111111111111111111111111);
    }

    function stageExternalInput(bytes32 externalHandle, uint256 value, address user) external {
        _stagedInputs[externalHandle] = value;
        _stagedUsers[externalHandle] = user;
    }

    function readClear(bytes32 handle) external view returns (uint256) {
        return _val(handle);
    }

    function trivialEncrypt(uint256 ct, FheType toType) external returns (bytes32 result) {
        result = _alloc(ct, toType, msg.sender);
    }

    function verifyInput(
        bytes32 inputHandle,
        address callerAddress,
        bytes memory inputProof,
        FheType inputType
    ) external returns (bytes32 result) {
        if (inputProof.length == 0 || _stagedUsers[inputHandle] != callerAddress) {
            revert InvalidInputProof();
        }
        result = _alloc(_stagedInputs[inputHandle], inputType, msg.sender);
    }

    function fheAdd(bytes32 lhs, bytes32 rhs, bytes1 scalarByte) external returns (bytes32) {
        uint64 a = uint64(_val(lhs));
        uint64 b = uint64(scalarByte == 0x01 ? uint256(rhs) : _val(rhs));
        unchecked {
            return _alloc(uint64(a + b), FheType.Uint64, msg.sender);
        }
    }

    function fheSub(bytes32 lhs, bytes32 rhs, bytes1 scalarByte) external returns (bytes32) {
        uint64 a = uint64(_val(lhs));
        uint64 b = uint64(scalarByte == 0x01 ? uint256(rhs) : _val(rhs));
        unchecked {
            return _alloc(uint64(a - b), FheType.Uint64, msg.sender);
        }
    }

    function fheMul(bytes32 lhs, bytes32 rhs, bytes1 scalarByte) external returns (bytes32) {
        uint64 a = uint64(_val(lhs));
        uint64 b = uint64(scalarByte == 0x01 ? uint256(rhs) : _val(rhs));
        unchecked {
            return _alloc(uint64(a * b), FheType.Uint64, msg.sender);
        }
    }

    function fheLe(bytes32 lhs, bytes32 rhs, bytes1 scalarByte) external returns (bytes32) {
        uint256 a = _val(lhs);
        uint256 b = scalarByte == 0x01 ? uint256(rhs) : _val(rhs);
        return _alloc(a <= b ? 1 : 0, FheType.Bool, msg.sender);
    }

    function fheLt(bytes32 lhs, bytes32 rhs, bytes1 scalarByte) external returns (bytes32) {
        uint256 a = _val(lhs);
        uint256 b = scalarByte == 0x01 ? uint256(rhs) : _val(rhs);
        return _alloc(a < b ? 1 : 0, FheType.Bool, msg.sender);
    }

    function fheGe(bytes32 lhs, bytes32 rhs, bytes1 scalarByte) external returns (bytes32) {
        uint256 a = _val(lhs);
        uint256 b = scalarByte == 0x01 ? uint256(rhs) : _val(rhs);
        return _alloc(a >= b ? 1 : 0, FheType.Bool, msg.sender);
    }

    function fheGt(bytes32 lhs, bytes32 rhs, bytes1 scalarByte) external returns (bytes32) {
        uint256 a = _val(lhs);
        uint256 b = scalarByte == 0x01 ? uint256(rhs) : _val(rhs);
        return _alloc(a > b ? 1 : 0, FheType.Bool, msg.sender);
    }

    function fheEq(bytes32 lhs, bytes32 rhs, bytes1 scalarByte) external returns (bytes32) {
        uint256 a = _val(lhs);
        uint256 b = scalarByte == 0x01 ? uint256(rhs) : _val(rhs);
        return _alloc(a == b ? 1 : 0, FheType.Bool, msg.sender);
    }

    function fheBitAnd(bytes32 lhs, bytes32 rhs, bytes1 scalarByte) external returns (bytes32) {
        uint256 a = _val(lhs);
        uint256 b = scalarByte == 0x01 ? uint256(rhs) : _val(rhs);
        return _alloc((a & b), FheType.Bool, msg.sender);
    }

    function fheBitOr(bytes32 lhs, bytes32 rhs, bytes1 scalarByte) external returns (bytes32) {
        uint256 a = _val(lhs);
        uint256 b = scalarByte == 0x01 ? uint256(rhs) : _val(rhs);
        return _alloc((a | b), FheType.Bool, msg.sender);
    }

    function fheMin(bytes32 lhs, bytes32 rhs, bytes1 scalarByte) external returns (bytes32) {
        uint256 a = _val(lhs);
        uint256 b = scalarByte == 0x01 ? uint256(rhs) : _val(rhs);
        return _alloc(a <= b ? a : b, FheType.Uint64, msg.sender);
    }

    function fheIfThenElse(bytes32 control, bytes32 ifTrue, bytes32 ifFalse) external returns (bytes32) {
        uint256 cond = _val(control);
        uint256 chosen = cond != 0 ? _val(ifTrue) : _val(ifFalse);
        return _alloc(chosen, FheType.Uint64, msg.sender);
    }

    function cast(bytes32 ct, FheType toType) external returns (bytes32) {
        return _alloc(_val(ct), toType, msg.sender);
    }

    function _val(bytes32 h) private view returns (uint256) {
        if (h == bytes32(0)) return 0;
        return _initialized[h] ? _values[h] : 0;
    }

    function _alloc(uint256 v, FheType t, address caller) private returns (bytes32 h) {
        uint256 id = _nonce++;
        // Embed FheType in byte 30 as Zama handles do.
        h = (keccak256(abi.encodePacked("ciphra.mock.handle", id)) & ~bytes32(uint256(0xffff))) | bytes32(uint256(uint8(t)) << 8);
        _values[h] = v;
        _types[h] = t;
        _initialized[h] = true;
        ACL.allowTransient(h, caller);
    }
}

contract MockUSDC is ERC20 {
    constructor() ERC20("USD Coin (Mock)", "USDCMock") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract MockConfidentialUSDC is ZamaBscConfig, ERC7984ERC20Wrapper {
    constructor(IERC20 underlying_)
        ERC7984("Confidential USDC (Mock)", "cUSDCMock", "https://docs.zama.org")
        ERC7984ERC20Wrapper(underlying_)
    {}
}
