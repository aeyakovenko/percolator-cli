# env.sh: KIT is the build directory (see README), Z is this folder. Every run: nice, 16 GB, a time limit, few threads
D=${KIT:?set KIT to the build directory}; Z=$(dirname $(readlink -f $0))
box() { systemd-run --user --scope -q -p MemoryMax=16G nice -n 10 timeout ${TMO:-600} "$@"; }
