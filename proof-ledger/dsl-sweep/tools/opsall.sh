#!/bin/sh
# Per-op reach inventory for every program (writes OUT/ops-<prog>.txt). Usage: opsall.sh DECLS.pkl OUTDIR
D=$1; O=$2; T=$(dirname "$0")/opscan.py
C=Percolator.Core
python3 -I $T $D core $C.SimpleOps.handleInitDex $C.SimpleOps.handleCreateMarket $C.SimpleOps.handleUpdateOracle $C.SimpleOps.handleInitPortfolio $C.VaultOps.handleDepositCollateral $C.VaultOps.handleWithdrawCollateral $C.VaultOps.handleDepositInsurance $C.VaultOps.handleWithdrawInsurance $C.Impl.handleRefreshLegDsl $C.Impl.handleTradeDsl $C.TradeAndLiqOps.handleLiquidate $C.TradeAndLiqOps.handleClearDeadLeg $C.SimpleOps.handleStartWindDown $C.SimpleOps.handleResolveMarket $C.TradeAndLiqOps.handleClaimResolved $C.SimpleOps.handleCloseAccount $C.VaultOps.handleClaimReward $C.SimpleOps.handleSetPortfolioMatcher $C.Impl.tradeWithMatcherEntry $C.VaultOps.handleDepositBuffer $C.VaultOps.handleWithdrawBuffer > $O/ops-core.txt
P=Percolator.PercolatorVault
python3 -I $T $D vault $P.handleInitVault $P.handleSetVaultMatcher $P.handleDepositVault $P.handleWithdrawVault $P.handleVaultTakeoverLiquidate $P.handleRequestWithdrawVault $P.handleCancelWithdrawVault $P.handleRequestVaultAmmExit $P.handleCancelVaultAmmExit $P.handleSettleMaturedWithdrawVault > $O/ops-vault.txt
I=Percolator.InsuranceModule
python3 -I $T $D ins $I.handleInitPool $I.handleDeposit $I.handleWithdraw $I.handleCloseReceipt $I.handleRequestWithdraw $I.handleCancelWithdraw > $O/ops-ins.txt
R=Percolator.RewardModule
python3 -I $T $D rew $R.handleInitReward $R.handleStartEpoch $R.handleSubmitBid $R.handleSettleEpoch $R.handleClaimQuote > $O/ops-rew.txt
G=Percolator.GovernanceModule
python3 -I $T $D gov $G.handleInitGovRealm $G.handleLockVoteCoins $G.handleUnlockVoteCoins $G.handleCreateProposal $G.handleCastVote $G.handleFinalizeProposal $G.handleAllocVoteRecord $G.handleCloseVoteEscrow $G.handleCloseVoteRecord $G.handleCloseProposal $G.handleVetoProposal > $O/ops-gov.txt
N=Percolator.IncentivesModule
python3 -I $T $D inc $N.handleInitWithGenesisTargets $N.handleInitEpochPool $N.handleSubmitReceipt $N.handleClaimEpoch $N.handleApplyGovProposal $N.handleAllocRecord $N.handleCloseReceiptCheckpoint $N.handleCloseAppliedProposal $N.handleVetoPendingActivation > $O/ops-inc.txt
A=Percolator.OracleAdapter; E=Percolator.EwmaOracle
python3 -I $T $D orc $A.handleInitAdapter $A.handleCrank $E.handleInitEwmaOracle $E.handleCrank $E.handleTriggerSettle > $O/ops-orc.txt
M=Percolator.Matcher; L=Percolator.LimitMatcher; X=Percolator.OracleAmmMatcher
python3 -I $T $D mat $M.handleInitPropAmm $M.handleUpdatePropAmm $M.handlePropAmmQuote $L.handleInitBook $L.handlePlaceOrder $L.handleFillOrders $L.handleCancelOrder $L.handleCancelAll $L.handleCrankTrailing $X.handleInitOracleAmm $X.handleOracleAmmQuote $X.handleRequestAmmExit $X.handleCancelAmmExit > $O/ops-mat.txt
