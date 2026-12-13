// Each thread reads VECTORS_PER_THREAD aligned 16-byte vectors. The host launches
// one whole number of tiles. One 32-bit checksum per warp keeps every load live.
extern "C" __global__ void initialize(uint4 *input) {
    unsigned i = blockIdx.x * blockDim.x + threadIdx.x;
    // A tile tag prevents high-index blocks from sharing checksums after overflow.
    unsigned tile = blockIdx.x / VECTORS_PER_THREAD;
    input[i] = make_uint4(
        i * 0x9e3779b9u + 7u + tile,
        i * 0x85ebca6bu + 13u,
        i * 0xc2b2ae35u + 31u,
        i * 0x27d4eb2du + 17u);
}

extern "C" __global__ void read_tiles(const uint4 *__restrict__ input,
                                      unsigned *__restrict__ checksums) {
    unsigned first = blockIdx.x * blockDim.x * VECTORS_PER_THREAD + threadIdx.x;
    uint4 sum = make_uint4(0, 0, 0, 0);
    #pragma unroll
    for (int j = 0; j < VECTORS_PER_THREAD; ++j) {
        uint4 x = input[first + j * blockDim.x];
        sum.x += x.x;
        sum.y += x.y;
        sum.z += x.z;
        sum.w += x.w;
    }
    unsigned total = sum.x + sum.y + sum.z + sum.w;
    for (int offset = 16; offset; offset >>= 1) {
        total += __shfl_down_sync(0xffffffffu, total, offset);
    }
    if ((threadIdx.x & 31u) == 0) {
        checksums[(blockIdx.x * blockDim.x + threadIdx.x) / 32] = total;
    }
}
