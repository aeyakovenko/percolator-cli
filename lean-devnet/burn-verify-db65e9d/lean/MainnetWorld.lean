/- OWN instantiation (not upstream): the TypedMigrationBounty Core theorem at the MAINNET round-11 keys.
   progId HYFrkpedXyt3sbUVx1BRaN8NifWyRtJR2u7DBJFxphFn (percolator, sha256 663da39b...), DEX
   7cBysoTzDtFJjkPqnkwVXQ1ud1ZRrFbzw1uBdXwpoR2p, DEX vault PDA GEDzjc5ykyYkR5G3jVEFpkxV8o64UJ7EF7CE9Goi5Vdg (bump 252,
   checked on chain: SPL account, owner = itself). Mirrors upstream `concreteTypedWorld` (TypedChainComposition.lean),
   with the same kernel-checked (`decide +kernel`) SHA-256 / Ed25519 obligations for all 256 bumps. -/
import Percolator.Verify.TypedMigrationBounty
open LeanSVM LeanSVM.Verify Percolator Percolator.Verify.TypedChainComposition

namespace BV.Mainnet
def prog : Pubkey := ⟨0xc7f6211cb5cbbcf5, 0x3269941a2b99425d, 0x321fac6e9c962f78, 0xc10e6c9a235c15c6⟩
def dex : Pubkey := ⟨0x3390c0919edd2962, 0xad28aea70b0a691, 0x39b4b904870be26f, 0x290c4dc959022793⟩
def vault : Pubkey := ⟨17843212238682079970, 9656894174937179659, 102186768095389162, 17226115713341973740⟩
def seedsOf (bump : UInt8) : List UInt8 := pda3SeedsBytes TAG_DEX_VAULT dex bump

theorem vault_valid :
    pdaDerive (seedsOf 252) (pubkeyToBytes prog) = pubkeyToBytes vault ∧ ConcreteIsOffCurvePda vault :=
  createProgramAddress_isValidPda _ _ _ (by decide) (by decide)

def bumpCheck (bump : UInt8) : Bool :=
  bump == 252 || LeanSVM.Verify.createProgramAddress (seedsOf bump) prog != vault

theorem bumps_checked : (List.range 256).all (fun n => bumpCheck (UInt8.ofNat n)) = true := by decide +kernel

def world : TypedWorld where
  progId := prog
  dexKey := dex
  vaultKey := vault
  vaultBump := 252
  allowedSigners := fun k => k ≠ vault
  allowedInboundPdas := fun k => k ≠ vault
  hVaultOff := vault_valid.2
  hVaultNotInbound := fun h => h rfl
  hVaultDerived := vault_valid.1
  vaultSeedDomain := fun seeds => ∃ bump, seeds = seedsOf bump
  hVaultInDomain := ⟨252, rfl⟩
  hVaultUnique := by
    rintro _ ⟨bump, rfl⟩ hDer
    have checked := List.all_eq_true.mp bumps_checked bump.toNat (List.mem_range.mpr bump.toNat_lt)
    have hKey : LeanSVM.Verify.createProgramAddress (seedsOf bump) prog = vault := by
      unfold LeanSVM.Verify.createProgramAddress
      rw [← pdaDerive_eq_createProgramAddressBytes, hDer, bytesToPubkey_pubkeyToBytes]
    exact congrArg seedsOf (by simpa [bumpCheck, hKey] using checked)

/-- Theorem 1 of TypedMigrationBounty at the mainnet keys. -/
theorem mainnet_core_frozen_and_withdraw_to_migrate :
    type_of% (@Percolator.Verify.TypedMigrationBounty.bounty_core_frozen_and_withdraw_to_migrate world) :=
  @Percolator.Verify.TypedMigrationBounty.bounty_core_frozen_and_withdraw_to_migrate world

#print axioms mainnet_core_frozen_and_withdraw_to_migrate
end BV.Mainnet
