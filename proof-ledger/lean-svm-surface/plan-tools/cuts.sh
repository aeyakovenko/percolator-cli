# --cut edge sets for PLAN.md §3. `source plan-tools/cuts.sh; plan-tools/meas.sh all --cut $DC $SY5 $RJ $MH $PDA`
P=LeanSVM.Compiler.CompileProofs.solanaSyscallSem
# defaultCpiHandler out of the SvmState / SvmMeta field defaults and serializeTx
DC="LeanSVM.SvmState=LeanSVM.defaultCpiHandler LeanSVM.Compiler.CompileProofs.SvmMeta=LeanSVM.defaultCpiHandler LeanSVM.Verify.serializeTx=LeanSVM.defaultCpiHandler"
# blake3 / keccak / secp256k1 arms (SURFACE.md §4)
SY="$P=LeanSVM.sysBlake3 $P=LeanSVM.sysKeccak256 $P=LeanSVM.sysSecp256k1Recover"
# only the 5 syscalls the shipped ELFs call (plan-tools/syscalls.py)
SY5="$SY"; for f in sysGetReturnData sysSetReturnData sysCreateProgramAddress sysGetRent sysLog sysLogComputeUnits sysMemcpy sysMemset sysMemcmp; do SY5="$SY5 $P=LeanSVM.$f"; done
# raw jump offsets instead of "off:"/"call:" label strings
RJ="LeanSVM.SBPF.RawDecoder.decodeOneWord=LeanSVM.SBPF.RawDecoder.encodeDelta16 LeanSVM.SBPF.RawDecoder.decodeOneWord=LeanSVM.SBPF.RawDecoder.encodeDelta32 LeanSVM.SBPF.AssembleSound.rawJump=LeanSVM.SBPF.RawDecoder.decodeDelta16 LeanSVM.SBPF.AssembleSound.rawStepAt=LeanSVM.SBPF.RawDecoder.decodeDelta32"
# syscalls keyed by hash (murmur3_32 / knownSyscalls move to proofs)
MH="LeanSVM.SBPF.RawDecoder.syscallOfHash=LeanSVM.SBPF.hashSyscallName"
# CryptoPda's second SHA-256 replaced by LeanSVM.Sha256.hash
PDA="LeanSVM.Verify.createProgramAddressBytes=LeanSVM.Verify.sha256"
